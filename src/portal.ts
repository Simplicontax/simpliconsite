import { previewDocument, closePreview } from './file-viewer';
import { mountAssistant } from './assistant';
import { reports } from './reports';
import { createLeadDesk, showClientDetails } from './leads';
import { organizerCalls } from './organizer-calls';
import { staffLogins } from './staff-logins';
import type { Provider, User } from '@supabase/supabase-js';
import { isSupabaseConfigured, supabase } from './supabase';
import { wireOrganizer } from './organizer';
import { wireTaxQuestionnaire } from './tax-questionnaire';

mountAssistant();

type StaffRole = 'preparer'|'reviewer'|'assistant';
const accessNames = {admin:'Administrator',preparer:'Tax expert · Preparer',reviewer:'Tax expert · Reviewer',assistant:'Tax assistant',client:'Client',team:'Team member'};
let calls:ReturnType<typeof organizerCalls>|undefined;
type Role = 'client' | 'team' | 'admin';
type TicketStatus = 'new' | 'open' | 'work_in_progress' | 'pending' | 'pending_for_review' | 'waiting_for_client' | 'completed' | 'waiting_on_client' | 'in_review' | 'ready_for_review' | 'complete';
type WorkspaceView = 'tickets' | 'documents' | 'users' | 'intake' | 'logins' | 'leads' | 'calls' | 'reports';
let reporting:ReturnType<typeof reports>|undefined;
let leads:ReturnType<typeof createLeadDesk>|undefined;
let loginAdmin:ReturnType<typeof staffLogins>|undefined;
let waitingUser:User|undefined;
let waitingPoll:number|undefined;
let recoveryUser:string|undefined;
type Profile = { id:string; email:string; fullName:string; phone:string; jobTitle:string; staffRole:StaffRole|null; role:Role; active:boolean; frozenAt?:string|null; removedAt?:string|null };
type Activity = {viaEmail?:boolean; id:string; authorId:string; author:string; authorInitials:string; text:string; time:string; createdAt:string; system:boolean };
type TicketDocument = { id:string; name:string; size:string; type:string; uploadedBy:string; uploadedById:string; createdAt?:string; storagePath?:string };
type Ticket = { submitted?:boolean; reviewerId:string;
  id:string; number:string; title:string; country:string; year:string; status:TicketStatus; priority:string;
  clientContact?:string; assigneeId:string; assigneeName:string; requesterId:string; requesterName:string; updated:string; description:string;
  activities:Activity[]; documents:TicketDocument[];
};
type DbProfile = { id:string; email:string; full_name:string; phone:string|null; job_title:string|null; staff_role:StaffRole|null; role:Role; active:boolean; frozen_at?:string|null; removed_at?:string|null };
type DbTicket = { submitted_for_review_at?:string; reviewer_id:string|null; id:string; ticket_number:string; requester_id:string; requester_email:string|null; requester_name:string|null; subject:string; description:string; country:string; tax_year:number; status:TicketStatus; priority:string; assigned_to:string|null; updated_at:string };
type DbComment = { via_email:boolean; review_only:boolean; notification_reads?:{activity_id:string}[]; id:string; ticket_id:string; author_id:string; body:string; is_system:boolean; created_at:string };
type DbDocument = { review_only:boolean; id:string; ticket_id:string; uploaded_by:string; storage_path:string; file_name:string; size_bytes:number; document_type:string|null; created_at:string };
type PortalCache = { version:number; userId:string; savedAt:number; profile:Profile; tickets:Ticket[]; profiles:Profile[]; selectedTicketId:string };


const PORTAL_CACHE_VERSION = 4;
const PORTAL_CACHE_MAX_AGE = 30 * 60 * 1000;
const PORTAL_CACHE_PREFIX = 'simplicon.portal.workspace.';
const blockedExtensions = new Set(['bat','cmd','com','exe','msi','msp','scr','ps1','psm1','vbs','vbe','js','jse','jar','sh','bash','zsh','ksh','csh','apk','app','dmg','iso','reg','dll','sys','lnk','url','php','phtml','py','pyc','rb','pl','cgi','wasm','html','htm','svg','env','htaccess','docm','xlsm','pptm','mp4','mov','avi','mkv','webm','wmv','m4v','mpeg','mpg','3gp','flv','ogv']);
const blockedMimeTypes = new Set(['application/x-msdownload','application/x-dosexec','application/x-executable','application/x-sh','application/x-bat','application/java-archive','application/vnd.microsoft.portable-executable','text/html','image/svg+xml','application/wasm']);

let tickets:Ticket[] = [];
let currentProfile:Profile|null = null;

let profilesDirectory:Profile[] = [];
let activeUserDirectoryTab:'clients'|'team' = 'clients';
let pendingUserAction:{memberId:string;action:'freeze'|'unfreeze'|'remove'}|null = null;
let pendingDeleteDocumentId = '';
let selectedTicketId = '';
let activeFilter = 'all';
type AuthMode = 'signin' | 'signup' | 'code';
let authMode: AuthMode = 'signin';
let intakeStep = 1;
let workspaceEntryInFlight = false;
let signInGeneration = 0;
let accessCheckInFlight = false;
let taxQuestionnaire: ReturnType<typeof wireTaxQuestionnaire> | undefined;
const readNotificationIds = new Set<string>();
let realtimeChannel: { unsubscribe: () => unknown }|null = null;
let realtimeRefreshTimer:number|undefined;
let ticketReplySyncTimer:number|undefined;
let ticketReplySyncInFlight=false;
let lastTicketReplySyncSignature='';

function portalCacheKey(userId:string):string { return `${PORTAL_CACHE_PREFIX}${userId}`; }
function clearWorkspaceCache(userId?:string):void {
  try{if(userId)sessionStorage.removeItem(portalCacheKey(userId));}
  catch{/* Storage can be unavailable in privacy modes. */}
}
function persistWorkspaceCache():void {
  if(currentProfile?.role!=='client')return;
  const payload:PortalCache={version:PORTAL_CACHE_VERSION,userId:currentProfile.id,savedAt:Date.now(),profile:currentProfile,tickets,profiles:profilesDirectory,selectedTicketId};
  try{sessionStorage.setItem(portalCacheKey(currentProfile.id),JSON.stringify(payload));}
  catch{/* Fresh network data remains the fallback. */}
}
function restoreWorkspaceCache(user:User):boolean {
  try{
    const raw=sessionStorage.getItem(portalCacheKey(user.id));if(!raw)return false;
    const cached=JSON.parse(raw) as Partial<PortalCache>;
    if(cached.version!==PORTAL_CACHE_VERSION||cached.userId!==user.id||!cached.profile||!Array.isArray(cached.tickets)||!Array.isArray(cached.profiles)||typeof cached.savedAt!=='number'||Date.now()-cached.savedAt>PORTAL_CACHE_MAX_AGE){clearWorkspaceCache(user.id);return false;}
    if(cached.profile.role!=='client'||cached.profile.email.toLowerCase()!==(user.email??'').toLowerCase()||!cached.profile.active||cached.profile.removedAt){clearWorkspaceCache(user.id);return false;}
    currentProfile=cached.profile;tickets=cached.tickets;profilesDirectory=cached.profiles;selectedTicketId=cached.selectedTicketId??tickets[0]?.id??'';
    return true;
  }catch{clearWorkspaceCache(user.id);return false;}
}

const el = <T extends HTMLElement>(id:string):T => {
  const node=document.getElementById(id);
  if(!node) throw new Error(`Missing element: ${id}`);
  return node as T;
};
const ticketList=el<HTMLDivElement>('ticketList');
const ticketDetail=el<HTMLDivElement>('ticketDetail');
const ticketEmpty=el<HTMLDivElement>('ticketEmpty');
const activityList=el<HTMLDivElement>('activityList');
const documentList=el<HTMLDivElement>('documentList');
const fileInput=el<HTMLInputElement>('fileInput');
const documentType=el<HTMLSelectElement>('documentType');
const toast=el<HTMLDivElement>('toast');

function escapeHtml(value:string):string { const node=document.createElement('div'); node.textContent=value; return node.innerHTML; }
function initials(name:string):string { return name.split(' ').filter(Boolean).map((part)=>part[0]).join('').slice(0,2).toUpperCase(); }
function countryCode(country:string):string { return ({'United States':'US','United Kingdom':'UK','Canada':'CA','India':'IN'} as Record<string,string>)[country]??'GL'; }
function statusLabel(status:TicketStatus):string { return ({new:'New',open:'Open',work_in_progress:'Work in Progress',pending:'Pending',pending_for_review:'Pending for Review',waiting_for_client:'Waiting for Client',completed:'Completed',waiting_on_client:'Waiting for Client',in_review:'Work in Progress',ready_for_review:'Pending for Review',complete:'Completed'} as Record<TicketStatus,string>)[status]; }
function isCompleted(status:TicketStatus):boolean { return status==='completed'||status==='complete'; }
function workflowStatusValue(status:TicketStatus):TicketStatus { return ({waiting_on_client:'waiting_for_client',in_review:'work_in_progress',ready_for_review:'pending_for_review',complete:'completed'} as Partial<Record<TicketStatus,TicketStatus>>)[status]??status; }
function roleLabel(role:Role):string { return accessNames[currentProfile?.staffRole??role]; }
function fileLabel(name:string):string { return (name.split('.').pop()??'FILE').toUpperCase().slice(0,4); }
function formatBytes(bytes:number):string { if(bytes<1024)return `${bytes} B`;if(bytes<1048576)return `${Math.round(bytes/1024)} KB`;return `${(bytes/1048576).toFixed(1)} MB`; }
function formatTime(value:string):string { return new Intl.DateTimeFormat('en',{month:'short',day:'numeric',hour:'numeric',minute:'2-digit'}).format(new Date(value)); }
function greetingForHour(hour:number):string { if(hour<12)return 'Good morning';if(hour<17)return 'Good afternoon';return 'Good evening'; }
function updateLocalGreeting():void { const node=document.getElementById('greetingText');if(node)node.textContent=greetingForHour(new Date().getHours()); }
function mobileDevice():boolean {
  const nav=navigator as Navigator & {userAgentData?:{mobile?:boolean}};
  const mobileAgent=/android|iphone|ipad|ipod|mobile|tablet|iemobile|windows phone|blackberry|bb10|opera mini|opera mobi|silk\/|kindle|webos/i;
  return Boolean(nav.userAgentData?.mobile)||mobileAgent.test(nav.userAgent)
    ||(nav.maxTouchPoints>1&&(/Macintosh/i.test(nav.userAgent)||Math.min(screen.width,screen.height)<=600));
}

function stopWaiting():void {
  window.clearInterval(waitingPoll);
  waitingPoll=undefined;
  waitingUser=undefined;
  el<HTMLElement>('loginWaiting').classList.add('hidden');
}

function waitForAdmin(user:User,reference:string):void {
  finishBootstrap();
  el<HTMLElement>('authShell').classList.add('hidden');
  el<HTMLElement>('portalApp').classList.add('hidden');
  el<HTMLInputElement>('authPassword').value='';
  el<HTMLElement>('loginWaiting').classList.remove('hidden');
  el<HTMLElement>('waitingStatus').textContent='Your request was sent. Keep this page open and the workspace will open automatically once approved.';
  el<HTMLElement>('waitingRef').textContent=reference;
  waitingUser=user;
  waitingPoll??=window.setInterval(()=>{
    if(waitingUser)void enterAuthenticatedWorkspace(waitingUser);
  },4000);
}

async function denyDevice(userId:string,message='This account requires a desktop or laptop. Please sign in there to continue.'):Promise<void> {
  clearWorkspaceCache(userId);
  currentProfile=null;
  stopTicketReplySync();
  void realtimeChannel?.unsubscribe();
  realtimeChannel=null;
  document.querySelectorAll<HTMLDialogElement>('dialog[open]').forEach(dialog=>dialog.close());
  finishBootstrap(true);
  setAuthMode('signin');
  el<HTMLElement>('organizerSignInStatus').textContent=message;
  await supabase?.auth.signOut({scope:'local'});
}

async function checkWorkspaceAccess(user:User,generation:number):Promise<Role|null>{
  if(!supabase)return null;
  const mobile=mobileDevice();
  const {data,error}=await supabase.rpc('workspace_access',{mobile});
  if(generation!==signInGeneration)return null;
  if(error)throw new Error('Unable to verify workspace access. Please try again.');
  if(data==='desktop_required'||(mobile&&data==='team')){
    await denyDevice(user.id);
    return null;
  }
  if(data==='approval_required'||data==='team'){
    const check=await supabase.rpc('staff_check_in');
    if(generation!==signInGeneration)return null;
    if(check.error||!check.data)throw new Error('Unable to verify sign-in approval. Please try again.');
    if(check.data.access==='approval_required'){
      waitForAdmin(user,check.data.reference);
      return null;
    }
    if(check.data.access==='team'){
      stopWaiting();
      return 'team';
    }
    await denyDevice(user.id,'This sign-in is no longer available. Please sign in again.');
    return null;
  }
  if(data==='rejected'||data==='revoked'){
    await denyDevice(user.id,data==='rejected'?'An admin declined this sign-in. Contact your administrator.':'An admin ended this session. Sign in again to request access.');
    return null;
  }
  if(data!=='admin'&&data!=='client'){
    clearWorkspaceCache(user.id);
    finishBootstrap(true);
    await supabase.auth.signOut({scope:'local'});
    showToast('This account is unavailable. Contact the administrator.',true);
    return null;
  }
  stopWaiting();
  return data;
}

async function verifyCurrentAccess():Promise<void> {
  if(!supabase||!currentProfile||accessCheckInFlight)return;accessCheckInFlight=true;
  const owner=currentProfile;
  if(owner.role==='team'){
    try{
      const {data,error,status}=await supabase.rpc('staff_check_in').abortSignal(AbortSignal.timeout(9000));
      if(owner!==currentProfile)return;
      const offline=el<HTMLDialogElement>('sessionOffline');
      if((error||!data)&&status!==401&&status!==403){
        if(!offline.open)offline.showModal();
      }else if(data?.access!=='team'){
        await denyDevice(owner.id,'Your session has ended. Sign in again to request access.');
      }else offline.close();
    }finally{accessCheckInFlight=false;}
    return;
  }
  try{const {data,error}=await supabase.from('profiles').select('active,removed_at,role,staff_role').eq('id',currentProfile.id).single();if(error||!currentProfile)return;if(data.role!==currentProfile.role||data.staff_role!==currentProfile.staffRole){location.reload();return;}if(!data.active||data.removed_at){clearWorkspaceCache(currentProfile.id);await supabase.auth.signOut({scope:'local'});currentProfile=null;finishBootstrap(true);showToast('Your workspace access has been disabled. Contact the administrator.',true);}}
  finally{accessCheckInFlight=false;}
}
function selectedTicket():Ticket|undefined { return tickets.find((ticket)=>ticket.id===selectedTicketId); }
function showToast(message:string,error=false):void { toast.textContent=message;toast.classList.toggle('error',error);toast.classList.add('show');window.setTimeout(()=>toast.classList.remove('show'),3400); }
async function notifyTicketParticipants(ticketId:string):Promise<boolean> {
  if(currentProfile?.staffRole==='preparer')return true;
  if(!supabase)return false;
  try{
    const {data:{session}}=await supabase.auth.getSession();if(!session)return false;
    const response=await fetch('/api/ticket-notification',{method:'POST',headers:{Authorization:`Bearer ${session.access_token}`,'Content-Type':'application/json'},body:JSON.stringify({ticketId})});
    const isJson=response.headers.get('content-type')?.includes('application/json');
    const payload=isJson?await response.json().catch(()=>null) as {error?:unknown;detail?:unknown}|null:null;
    if(!response.ok){console.error('Ticket email notification failed:',response.status,typeof payload?.error==='string'?payload.error:'Unknown notification error',typeof payload?.detail==='string'?payload.detail:'');return false;}
    if(!isJson){console.error('Ticket email notification failed: non-JSON response');return false;}
    return true;
  }catch(error){console.error('Ticket email notification failed:',error);return false;}
}
async function syncTicketEmailReplies(announce=false):Promise<boolean> {
  if(!supabase||currentProfile?.role!=='admin'||ticketReplySyncInFlight)return false;
  ticketReplySyncInFlight=true;
  try{
    const {data:{session}}=await supabase.auth.getSession();
    if(!session){el<HTMLElement>('replySyncStatus').textContent='Sync paused: session expired. Please sign in again.';return false;}
    const controller=new AbortController();
    const timeoutId=window.setTimeout(()=>controller.abort(),55000);
    let response:Response;
    try{
      response=await fetch('/api/sync-ticket-replies',{method:'POST',cache:'no-store',headers:{Authorization:'Bearer '+session.access_token},signal:controller.signal});
    }catch(fetchError){
      el<HTMLElement>('replySyncStatus').textContent=fetchError instanceof Error&&fetchError.name==='AbortError'?'Mailbox check is taking longer than expected. Retrying…':'Sync error: '+(fetchError instanceof Error?fetchError.message:'Network error');
      return false;
    }finally{window.clearTimeout(timeoutId);}
    if(!response.ok){
      const errText=await response.text();
      console.error('Ticket reply sync failed:',response.status,errText);
      el<HTMLElement>('replySyncStatus').textContent='Mailbox sync failed ('+response.status+') — '+errText.slice(0,120);
      return false;
    }
    const result=await response.json() as {mailbox?:string;imported?:number;scanned?:number;remaining?:number;skipped?:Record<string,number>};
      const signature=JSON.stringify(result);if(signature!==lastTicketReplySyncSignature){console.log('Ticket reply sync result:',result);lastTicketReplySyncSignature=signature;}
      const ts=new Date().toLocaleTimeString([],{hour:'2-digit',minute:'2-digit'});
      el<HTMLElement>('replySyncStatus').textContent='Support inbox · '+ts+(result.imported?' · '+result.imported+' new':'');
      if(result.imported){await refreshTicketData();if(announce)showToast(String(result.imported)+' email '+(result.imported===1?'reply was':'replies were')+' added to ticket chat.');}
      if((result.remaining??0)>0)window.setTimeout(()=>void syncTicketEmailReplies(false),800);
      return true;
    }catch(error){console.error('Ticket reply sync failed:',error);el<HTMLElement>('replySyncStatus').textContent=`Sync error: ${error instanceof Error?error.message:'Unknown'}`;return false;}
    finally{ticketReplySyncInFlight=false;}
  }
  function startTicketReplySync():void {
    stopTicketReplySync();
    const bar=document.getElementById('replySyncBar');
    if(currentProfile?.role==='admin'&&bar)bar.classList.remove('hidden');
    const run=()=>{
      if(currentProfile?.role!=='admin'||document.visibilityState!=='visible')return;
      void syncTicketEmailReplies(false);
    };
    console.warn('Ticket reply polling started:',{role:currentProfile?.role??'none',intervalMs:15000});
    run();
    ticketReplySyncTimer=window.setInterval(run,15000);
  }

function stopTicketReplySync():void { if(ticketReplySyncTimer)window.clearInterval(ticketReplySyncTimer);ticketReplySyncTimer=undefined; }
function subscribeToTicketComments():void {
  realtimeChannel?.unsubscribe();realtimeChannel=null;if(!supabase||!currentProfile)return;
  realtimeChannel=supabase.channel('ticket-comments:'+currentProfile.id).on('postgres_changes',{event:'INSERT',schema:'public',table:'ticket_comments'},()=>{
    if(realtimeRefreshTimer)window.clearTimeout(realtimeRefreshTimer);realtimeRefreshTimer=window.setTimeout(()=>void refreshTicketData(),120);
  }).on('postgres_changes',{event:'INSERT',schema:'public',table:'notification_reads',filter:'user_id=eq.'+currentProfile.id},event=>{
    const id=event.new.activity_id;
    const ticket=tickets.find(t=>t.activities.some(a=>a.id===id));
    if(ticket){readNotificationIds.add(ticket.id+':'+id);persistReadNotifications();renderNotifications();}
  }).subscribe();
}
async function refreshTicketData(manual=false):Promise<void> {
  const owner=currentProfile;
  if(!owner||owner.staffRole==='assistant')return;
  try{
    await loadSupabaseData();
    if(owner!==currentProfile)return;
    if(manual)renderAssigneeOptions();
    renderAll();
    if(explicitlyOpened===selectedTicketId&&document.visibilityState==='visible'
      &&!document.querySelector('dialog[open],#notificationDialog:popover-open')&&activityList.getClientRects().length){
      const rect=activityList.getBoundingClientRect();
      if(rect.top>=0&&rect.top<innerHeight&&activityList.scrollTop===0)markTicketRead();
    }
  }catch(error){
    console.error('Unable to refresh live ticket activity:',error);
    if(manual&&owner===currentProfile)showToast('Couldn’t refresh assignments. Please try again.',true);
  }
}
function setButtonLoading(button:HTMLButtonElement,busy:boolean,label='Working…'):void {
  if(busy){button.dataset.originalHtml=button.innerHTML;button.disabled=true;button.classList.add('is-loading');button.innerHTML=`<span class="round-spinner" aria-hidden="true"></span><span>${escapeHtml(label)}</span>`;return;}
  button.disabled=false;button.classList.remove('is-loading');if(button.dataset.originalHtml){button.innerHTML=button.dataset.originalHtml;delete button.dataset.originalHtml;}
}
function finishBootstrap(showAuth=false):void {
  document.body.classList.remove('app-initializing');el<HTMLElement>('appBootstrap').classList.add('hidden');
  if(showAuth){
    stopWaiting();
    loginAdmin?.stop();reporting?.close();leads?.close();leads=undefined;
    document.querySelectorAll<HTMLDialogElement>('dialog[open]').forEach(dialog=>dialog.close());
    closeNotifications();
    el<HTMLDialogElement>('profileDialog').close();
    el<HTMLFormElement>('profileForm').reset();
    commentDrafts.clear();
    el<HTMLTextAreaElement>('commentInput').value='';
    for(const id of ['manualTicketName','manualTicketEmail','documentSearch'])el<HTMLInputElement>(id).value='';
    for(const id of ['activityList','ticketList','notificationList','globalDocumentList','detailDescription'])el<HTMLElement>(id).replaceChildren();
    activeFilter='all';el<HTMLInputElement>('ticketSearch').value='';el<HTMLInputElement>('peopleSearch').value='';el<HTMLElement>('clientContact').textContent='';el<HTMLElement>('userPageList').replaceChildren();closePreview();explicitlyOpened='';calls?.close();tickets=[];profilesDirectory=[];readNotificationIds.clear();taxQuestionnaire?.close();el<HTMLDialogElement>('filingBankDialog').close();el<HTMLElement>('resumeFilingQuestionnaire').classList.add('hidden');el<HTMLElement>('portalApp').classList.add('hidden');el<HTMLElement>('authShell').classList.remove('hidden');closeAccountMenu();}
}
function closeAccountMenu():void { const menu=document.getElementById('accountMenu');const button=document.getElementById('accountMenuButton');menu?.classList.add('hidden');button?.setAttribute('aria-expanded','false'); }
type IQ={s:string;id:string;q:string;t:string;o:string[];r:boolean};
const intakeData=`Filing profile|taxYear|Which tax year are you filing?|select|2026,2025,2024|1~Filing profile|filingCountry|What is your primary filing country?|select|United States,United Kingdom,Canada,India|1~Filing profile|filingStatus|What is your filing status?|select|Single,Married filing jointly,Married filing separately,Head of household,Civil partnership,Not sure|1~Personal details|firstName|What is your first name?|text||1~Personal details|lastName|What is your last name?|text||1~Personal details|dateOfBirth|What is your date of birth?|date||1~Personal details|taxIdType|Which tax ID will you use?|select|SSN,ITIN,UTR,SIN,PAN,Other,Not sure|1~Contact and residency|email|What is the best email for tax updates?|email||1~Contact and residency|phone|What is the best phone number to reach you?|text||0~Contact and residency|streetAddress|What is your current street address?|text||1~Contact and residency|city|Which city do you live in?|text||1~Contact and residency|stateProvinceCounty|What is your state, province, or county?|text||0~Contact and residency|postalCode|What is your postal code?|text||1~Contact and residency|residencyCountry|Which country are you currently resident in?|text||1~Contact and residency|residencyChanged|Did your residency change during the tax year?|radio|Yes,No,Not sure|1~Income and employment|hasIncome|Do you have income or employment sources to report?|radio|Yes,No,Not sure|1~Income and employment|incomeSources|Add each income source|income||0~Deductions and credits|deductions|Add deductions or credits that may apply|deduction||0~International details|multiCountry|Did you live or work in more than one country?|international||1~International details|foreignAccounts|Did you hold foreign bank or investment accounts?|international||1~International details|foreignThreshold|Did combined foreign balances exceed reporting thresholds?|international||1~International details|foreignProperty|Did you own foreign property?|international||1~International details|foreignBusinessIncome|Did you receive foreign employment or business income?|international||1~International details|foreignPension|Did you receive foreign pension income?|international||1~International details|foreignInterest|Did you receive foreign dividends or interest?|international||1~International details|foreignAssetsCrypto|Did you dispose of foreign assets or cryptocurrency?|international||1~International details|treatyRelief|Did you claim treaty relief in a prior year?|international||1~International details|crossBorderFacts|Are there any other cross-border facts your preparer should know?|textarea||0~Document checklist|identityTaxId|Do identity and tax ID documents apply to your filing?|radio|Yes,No,Not sure|1~Document checklist|employmentDocuments|Do employment-income documents apply to your filing?|radio|Yes,No,Not sure|1~Document checklist|businessDocuments|Do self-employment or business documents apply to your filing?|radio|Yes,No,Not sure|1~Document checklist|interestDocuments|Do interest or dividend documents apply to your filing?|radio|Yes,No,Not sure|1~Document checklist|investmentDocuments|Do investments or capital-gains documents apply to your filing?|radio|Yes,No,Not sure|1~Document checklist|propertyDocuments|Do property or rental documents apply to your filing?|radio|Yes,No,Not sure|1~Document checklist|retirementDocuments|Do retirement or pension documents apply to your filing?|radio|Yes,No,Not sure|1~Document checklist|educationDocuments|Do education documents apply to your filing?|radio|Yes,No,Not sure|1~Document checklist|charityDocuments|Do charitable-giving documents apply to your filing?|radio|Yes,No,Not sure|1~Document checklist|foreignDocuments|Do foreign-account or foreign-income documents apply to your filing?|radio|Yes,No,Not sure|1~Document checklist|priorReturn|Do you have a prior-year tax return to provide?|radio|Yes,No,Not sure|1`;
const intakeQuestions:IQ[]=intakeData.split('~').map((row)=>{const [s,id,q,t,o,r]=row.split('|');return{s,id,q,t,o:o?o.split(','):[],r:r==='1'};});
let intakeAnswers:Record<string,string>={};let intakeIncome:Record<string,string>[]=[];let intakeDeductions:Record<string,string>[]=[];
type SavedIntake = {
  answers:Record<string,string>;income:Record<string,string>[];deductions:Record<string,string>[];
  pendingIncome?:Record<string,string>;pendingDeduction?:Record<string,string>;
  questionId?:string;status?:'draft'|'complete';savedAt:string;
};
let intakePendingIncome:Record<string,string>={};
let intakePendingDeduction:Record<string,string>={};
let intakeStatus:'draft'|'complete'='draft';
function intakeStorageKey():string{return `simplicon.intake-preview:${currentProfile?.id??'guest'}`;}
function readSavedIntake():SavedIntake|null {
  try {
    const raw=localStorage.getItem(intakeStorageKey());if(!raw)return null;
    const saved=JSON.parse(raw) as SavedIntake;
    if(!saved||typeof saved.answers!=='object'||!saved.answers||!Array.isArray(saved.income)||!Array.isArray(saved.deductions))return null;
    return saved;
  }catch{return null;}
}
function saveIntakeProgress(status=intakeStatus):boolean {
  saveAnswer();
  if(!Object.values(intakeAnswers).some(Boolean)&&!intakeIncome.length&&!intakeDeductions.length&&!Object.values(intakePendingIncome).some(Boolean)&&!Object.values(intakePendingDeduction).some(Boolean))return false;
  const saved:SavedIntake={answers:intakeAnswers,income:intakeIncome,deductions:intakeDeductions,pendingIncome:intakePendingIncome,pendingDeduction:intakePendingDeduction,questionId:activeQuestions()[intakeStep]?.id,status,savedAt:new Date().toISOString()};
  try {
    localStorage.setItem(intakeStorageKey(),JSON.stringify(saved));intakeStatus=status;
    el<HTMLElement>('intakeSaveStatus').textContent=status==='complete'?'Questionnaire saved.':'Draft saved. Resume it from Tickets.';
    renderIntakeDraft();
    return true;
  }catch{el<HTMLElement>('intakeSaveStatus').textContent='Unable to save progress. Keep this questionnaire open and try again.';return false;}
}
function renderIntakeDraft():void {
  const container=el<HTMLElement>('ticketDrafts');
  const saved=readSavedIntake();
  // Older questionnaires were only stored after the final Save action.
  const visible=saved?.status==='draft';container.classList.toggle('hidden',!visible);
  if(!visible||!saved){container.replaceChildren();return;}
  const questions=intakeQuestions.filter((q)=>q.id!=='incomeSources'||saved.answers.hasIncome==='Yes');
  const answered=questions.filter((q)=>q.t==='income'?saved.income.length:q.t==='deduction'?saved.deductions.length:Boolean(saved.answers[q.id])).length;
  const filing=[saved.answers.filingCountry,saved.answers.taxYear].filter(Boolean).join(' · ');
  container.innerHTML=`<h3>Saved drafts</h3><button type="button" class="intake-draft-card" id="resumeIntakeDraft"><span class="intake-draft-copy"><strong>Tax questionnaire${filing?` · ${escapeHtml(filing)}`:''}</strong><span>${answered} of ${questions.length} questions answered</span><small>Saved ${Number.isFinite(Date.parse(saved.savedAt))?escapeHtml(formatTime(saved.savedAt)):'in this browser'} · This browser</small></span><span class="intake-draft-resume">Resume →</span></button>`;
  el<HTMLButtonElement>('resumeIntakeDraft').addEventListener('click',openIntakeDialog);
}
function activeQuestions():IQ[]{return intakeQuestions.filter((q)=>q.id!=='incomeSources'||intakeAnswers.hasIncome==='Yes');}
function radio(q:IQ):string{return q.o.map((o)=>`<label class="intake-choice"><input type="radio" name="intake-answer" value="${o}"${intakeAnswers[q.id]===o?' checked':''}${q.r?' required':''}><span>${o}</span></label>`).join('');}
function list(items:Record<string,string>[],key:string,attribute:string):string{return items.length?`<div class="intake-entry-list">${items.map((item,i)=>`<article><span>${escapeHtml(item[key])}</span><button type="button" ${attribute}="${i}">×</button></article>`).join('')}</div>`:'<p class="intake-empty">No entries added yet.</p>';}
function collection(kind:'income'|'deduction'):string {
  const fields=kind==='income'?[['type','Income type','Employment,Self-employment or business,Interest or dividends,Investments or capital gains,Property or rental,Retirement or pension,Other income'],['payer','Payer or employer',''],['country','Country',''],['currency','Currency',''],['gross','Gross amount',''],['withheld','Tax withheld',''],['document','Document available?','Yes,No,Not sure'],['notes','Notes','']]:[['category','Category','Medical or health expenses,Education,Charitable giving,Child or dependent care,Retirement contribution,Mortgage or property expense,Business expense,Other deduction or credit'],['provider','Description or provider',''],['country','Country',''],['currency','Currency',''],['amount','Amount',''],['document','Supporting document?','Yes,No,Not sure']];
  const pending=kind==='income'?intakePendingIncome:intakePendingDeduction;
  return `<div class="intake-collection"><div class="intake-collection-form">${fields.map(([id,label,choices])=>`<label>${label}${choices?`<select data-${kind}="${id}"><option value="">Choose one</option>${choices.split(',').map((choice)=>`<option${pending[id]===choice?' selected':''}>${choice}</option>`).join('')}</select>`:`<input data-${kind}="${id}" value="${escapeHtml(pending[id]??'')}">`}</label>`).join('')}</div><button type="button" class="intake-add-entry" id="add${kind==='income'?'IncomeSource':'Deduction'}">Add ${kind==='income'?'income source':'deduction or credit'}</button>${list(kind==='income'?intakeIncome:intakeDeductions,kind==='income'?'type':'category','data-remove-'+kind)}</div>`;
}
function taxYearMarkup():string {
  const currentYear=new Date().getFullYear();
  const recentYears=Array.from({length:4},(_,index)=>String(currentYear-index));
  const savedYear=intakeAnswers.taxYear??'';
  const earlierSelected=Boolean(savedYear)&&!recentYears.includes(savedYear);
  return `<div class="intake-choice-grid intake-year-grid">${recentYears.map((year)=>`<label class="intake-choice"><input type="radio" name="intake-answer" value="${year}"${savedYear===year?' checked':''} required><span>${year}</span></label>`).join('')}<div class="intake-earlier-choice"><label class="intake-choice"><input type="radio" name="intake-answer" value="earlier"${earlierSelected?' checked':''} required><span>Earlier year</span></label><input data-intake-earlier type="number" inputmode="numeric" min="1900" max="${currentYear-4}" step="1" placeholder="Enter tax year" value="${earlierSelected?escapeHtml(savedYear):''}" aria-label="Earlier tax year" required></div></div>`;
}
function markup(q:IQ):string{if(q.id==='taxYear')return taxYearMarkup();if(q.t==='income')return collection('income');if(q.t==='deduction')return collection('deduction');if(q.t==='international')return `<div class="intake-choice-grid">${radio({...q,o:['Yes','No','Not sure']})}</div><div class="intake-follow-up"><label>Country or jurisdiction<input data-country value="${escapeHtml(intakeAnswers[q.id+'Country']??'')}"></label><label>Details<textarea data-details>${escapeHtml(intakeAnswers[q.id+'Details']??'')}</textarea></label></div>`;if(q.t==='radio'||q.t==='select')return `<div class="intake-choice-grid">${radio(q)}</div>`;if(q.t==='textarea')return `<textarea data-intake-answer placeholder="Optional details">${escapeHtml(intakeAnswers[q.id]??'')}</textarea>`;return `<input data-intake-answer type="${q.t==='email'?'email':q.t==='date'?'date':'text'}" value="${escapeHtml(intakeAnswers[q.id]??'')}"${q.r?' required':''}>`;}
function renderIntakeSlide():void{const qs=activeQuestions();intakeStep=Math.max(0,Math.min(intakeStep,qs.length-1));const q=qs[intakeStep];el<HTMLElement>('intakeSection').textContent=q.s;el<HTMLElement>('intakeQuestion').textContent=q.q;el<HTMLElement>('intakeGuidance').textContent=q.id==='taxYear'?'Select a recent year or enter an earlier one.':q.t==='income'?'One row per employer, business, account, property, pension, or other source.':q.t==='deduction'?'Enter the best-known annual amount.':q.t==='international'?'Add the country or jurisdiction and any useful detail when it applies.':'Answer one question at a time. You can go back whenever you need to.';el<HTMLElement>('intakeProgressText').textContent=`Question ${intakeStep+1} of ${qs.length}`;el<HTMLElement>('intakeProgressBar').style.width=`${100*(intakeStep+1)/qs.length}%`;el<HTMLElement>('intakeSlide').innerHTML=markup(q);el<HTMLButtonElement>('intakeBackButton').disabled=intakeStep===0;el<HTMLButtonElement>('intakeSkipButton').classList.toggle('hidden',q.r||intakeStep===qs.length-1);el<HTMLButtonElement>('intakeNextButton').classList.toggle('hidden',intakeStep===qs.length-1);el<HTMLButtonElement>('intakeSubmitButton').classList.toggle('hidden',intakeStep!==qs.length-1);document.getElementById('addIncomeSource')?.addEventListener('click',()=>addCollection('income'));document.getElementById('addDeduction')?.addEventListener('click',()=>addCollection('deduction'));document.querySelectorAll<HTMLButtonElement>('[data-remove-income]').forEach((b)=>b.addEventListener('click',()=>{intakeIncome.splice(Number(b.dataset.removeIncome),1);renderIntakeSlide();}));document.querySelectorAll<HTMLButtonElement>('[data-remove-deduction]').forEach((b)=>b.addEventListener('click',()=>{intakeDeductions.splice(Number(b.dataset.removeDeduction),1);renderIntakeSlide();}));}
function addCollection(kind:'income'|'deduction'):void{const data:Record<string,string>={};document.querySelectorAll<HTMLInputElement|HTMLSelectElement>('[data-'+kind+']').forEach((x)=>data[x.getAttribute('data-'+kind)??'']=x.value.trim());const keys=kind==='income'?['type','payer','country','currency','gross']:['category','provider','country','currency','amount'];if(keys.some((key)=>!data[key])){showToast('Complete the required fields before adding this entry.',true);return;}(kind==='income'?intakeIncome:intakeDeductions).push(data);if(kind==='income')intakePendingIncome={};else intakePendingDeduction={};renderIntakeSlide();saveIntakeProgress('draft');}
function saveAnswer():void{const q=activeQuestions()[intakeStep];if(!q)return;if(q.t==='income'||q.t==='deduction'){const pending:Record<string,string>={};el<HTMLElement>('intakeSlide').querySelectorAll<HTMLInputElement|HTMLSelectElement>(`[data-${q.t}]`).forEach((input)=>pending[input.getAttribute(`data-${q.t}`)??'']=input.value.trim());if(q.t==='income')intakePendingIncome=pending;else intakePendingDeduction=pending;return;}const choice=document.querySelector<HTMLInputElement>('input[name="intake-answer"]:checked');if(q.id==='taxYear'){intakeAnswers.taxYear=choice?.value==='earlier'?(document.querySelector<HTMLInputElement>('[data-intake-earlier]')?.value.trim()??''):(choice?.value??'');return;}intakeAnswers[q.id]=(q.t==='radio'||q.t==='select'||q.t==='international')?(choice?.value??''):document.querySelector<HTMLInputElement|HTMLSelectElement|HTMLTextAreaElement>('[data-intake-answer]')?.value.trim()??'';if(q.t==='international'){intakeAnswers[q.id+'Country']=document.querySelector<HTMLInputElement>('[data-country]')?.value.trim()??'';intakeAnswers[q.id+'Details']=document.querySelector<HTMLTextAreaElement>('[data-details]')?.value.trim()??'';}}
function validAnswer():boolean{const q=activeQuestions()[intakeStep];if(!q?.r)return true;if(q.id==='taxYear'){const choice=document.querySelector<HTMLInputElement>('input[name="intake-answer"]:checked');if(!choice)return false;if(choice.value==='earlier')return document.querySelector<HTMLInputElement>('[data-intake-earlier]')?.reportValidity()??false;return true;}if(q.t==='radio'||q.t==='select'||q.t==='international')return Boolean(document.querySelector('input[name="intake-answer"]:checked'));return document.querySelector<HTMLInputElement|HTMLSelectElement>('[data-intake-answer]')?.reportValidity()??true;}
function setIntakeStep(step:number):void{saveIntakeProgress();intakeStep=step;renderIntakeSlide();saveIntakeProgress();}
function openIntakeDialog():void {
  const saved=readSavedIntake();
  intakeAnswers=saved?.answers??{};intakeIncome=saved?.income??[];intakeDeductions=saved?.deductions??[];
  intakePendingIncome=saved?.pendingIncome??{};intakePendingDeduction=saved?.pendingDeduction??{};
  intakeStatus=saved?.status??(saved?'complete':'draft');
  const resumeIndex=saved?.status==='draft'?activeQuestions().findIndex((q)=>q.id===saved.questionId):0;
  intakeStep=Math.max(0,resumeIndex);renderIntakeSlide();
  el<HTMLElement>('intakeSaveStatus').textContent=saved?'Your saved answers are ready.':'Progress saves as you answer.';
  const dialog=el<HTMLDialogElement>('intakeDialog');if(!dialog.open)dialog.showModal();
}
function intakeSelections(name:string):string[]{return [...document.querySelectorAll<HTMLInputElement>(`input[name="${name}"]:checked`)].map((input)=>input.value);}
function buildRequestDescription(notes:string):string{const p=[`Filing type: ${el<HTMLSelectElement>('newTicketService').value}`,`Residency: ${el<HTMLSelectElement>('newTicketResidency').value||'Not provided'}`,`Relevant areas: ${intakeSelections('newTicketScope').join(', ')||'Not provided'}`,`Important deadline: ${el<HTMLInputElement>('newTicketDeadline').value||'Not provided'}`,`Preferred contact: ${el<HTMLSelectElement>('newTicketContactMethod').value}`];return `Request details\n${p.join('\n')}\n\nClient notes\n${notes}`;}
function advanceIntake():void {
  if(!validAnswer()){showToast('Please answer this question before continuing.',true);return;}
  if(intakeStep<activeQuestions().length-1){setIntakeStep(intakeStep+1);el<HTMLElement>('intakeSlide').querySelector<HTMLElement>('input:checked,input,select,textarea')?.focus();}
  else {saveIntakeProgress();el<HTMLButtonElement>('intakeSubmitButton').focus();}
}
function wireIntake():void {
  const dialog=el<HTMLDialogElement>('intakeDialog');const form=el<HTMLFormElement>('intakeForm');
  el<HTMLButtonElement>('openIntakeButton').addEventListener('click',openIntakeDialog);
  el<HTMLButtonElement>('closeIntakeButton').addEventListener('click',()=>dialog.close());
  dialog.addEventListener('close',()=>saveIntakeProgress());
  window.addEventListener('pagehide',()=>{if(dialog.open)saveIntakeProgress();});
  el<HTMLButtonElement>('intakeBackButton').addEventListener('click',()=>setIntakeStep(intakeStep-1));
  el<HTMLButtonElement>('intakeSkipButton').addEventListener('click',()=>setIntakeStep(intakeStep+1));
  el<HTMLButtonElement>('intakeNextButton').addEventListener('click',advanceIntake);
  el<HTMLElement>('intakeSlide').addEventListener('input',()=>saveIntakeProgress('draft'));
  el<HTMLElement>('intakeSlide').addEventListener('change',()=>saveIntakeProgress('draft'));
  el<HTMLElement>('intakeSlide').addEventListener('click',(event)=>{
    if(event.target instanceof Element&&event.target.closest('[data-remove-income],[data-remove-deduction]'))saveIntakeProgress('draft');
  });
  el<HTMLElement>('intakeSlide').addEventListener('keydown',(event)=>{
    if(event.key!=='Enter'||event.isComposing||event.shiftKey||event.ctrlKey||event.metaKey||event.altKey||event.target instanceof HTMLButtonElement)return;
    event.preventDefault();advanceIntake();
  });
  form.addEventListener('submit',(event)=>{
    event.preventDefault();
    if(intakeStep!==activeQuestions().length-1||event.submitter!==el<HTMLButtonElement>('intakeSubmitButton')){advanceIntake();return;}
    if(!validAnswer()){showToast('Please answer this question before saving your questionnaire.',true);return;}
    if(saveIntakeProgress('complete')){dialog.close();showToast('Questionnaire saved.');}
  });
}

function setAuthMode(mode:AuthMode):void {
  authMode=mode;
  const signingUp=mode==='signup';
  const usingCode=mode==='code';
  el<HTMLElement>('authShell').dataset.authMode=mode;
  document.querySelectorAll<HTMLButtonElement>('[data-auth-mode]').forEach((button)=>button.classList.toggle('active',button.dataset.authMode===(signingUp?'signup':'signin')));
  const signinLink=el<HTMLAnchorElement>('authHeaderSignin');const signupLink=el<HTMLAnchorElement>('authHeaderSignup');
  signinLink.classList.toggle('active',!signingUp);signupLink.classList.toggle('active',signingUp);
  signinLink.setAttribute('aria-current',signingUp?'false':'page');signupLink.setAttribute('aria-current',signingUp?'page':'false');
  el<HTMLElement>('authTitle').textContent=signingUp?'Create your account':'Sign in to your workspace';
  el<HTMLElement>('authSubtitle').textContent=signingUp?'Complete five screens to create your client account.':usingCode?'Enter the one-time code from your Tax Organizer email.':'Use the email address connected to your account.';
  el<HTMLElement>('authForm').classList.toggle('hidden',signingUp);
  el<HTMLButtonElement>('openOrganizer').classList.toggle('hidden',!signingUp);
  el<HTMLElement>('organizerSignInStatus').textContent='';
  el<HTMLButtonElement>('forgotPassword').textContent=usingCode?'Email me a new sign-in link':'Forgot password?';
  el<HTMLElement>('authPasswordLabel').textContent=usingCode?'One-time login code':'Password';
  const credential=el<HTMLInputElement>('authPassword');
  credential.value='';
  credential.type=usingCode?'text':'password';
  credential.placeholder=usingCode?'Code from your email':'At least 8 characters';
  credential.minLength=usingCode?6:8;
  credential.autocomplete=usingCode?'one-time-code':'current-password';
  credential.inputMode=usingCode?'numeric':'';
}

async function authenticate(event:SubmitEvent):Promise<void> {
  event.preventDefault();
  if(authMode==='signup')return;
  if(!supabase){showToast('The secure workspace is unavailable.',true);return;}
  const submitButton=el<HTMLButtonElement>('authSubmit');setButtonLoading(submitButton,true,'Signing in…');
  el<HTMLElement>('organizerSignInStatus').textContent='';
  const email=el<HTMLInputElement>('authEmail').value.trim().toLowerCase();
  const password=el<HTMLInputElement>('authPassword').value;
  try {
    const {data,error}=authMode==='code'
      ?await supabase.auth.verifyOtp({email,token:password.trim(),type:'email'})
      :await supabase.auth.signInWithPassword({email,password});
    if(error||!data.user)throw error??new Error('Unable to sign in.');
    await enterAuthenticatedWorkspace(data.user);
  }catch(error){showToast(error instanceof Error?error.message:'Authentication failed.',true);}finally{setButtonLoading(submitButton,false);}
}

async function authenticateWithProvider(provider:Provider,button:HTMLButtonElement):Promise<void> {
  if(!supabase){showToast('The secure workspace is unavailable.',true);return;}
  const originalHtml=button.innerHTML;button.disabled=true;button.setAttribute('aria-busy','true');button.innerHTML='<span class="round-spinner" aria-hidden="true"></span>';
  try{
    const {error}=await supabase.auth.signInWithOAuth({provider,options:{redirectTo:window.location.origin+'/portal.html'}});
    if(error)throw error;
  }catch(error){showToast(error instanceof Error?error.message:'Unable to continue with '+provider+'.',true);button.disabled=false;button.removeAttribute('aria-busy');button.innerHTML=originalHtml;}
}

async function enterAuthenticatedWorkspace(user:User):Promise<void> {
  if(!supabase||workspaceEntryInFlight)return;workspaceEntryInFlight=true;
  const generation=signInGeneration;
  try{
    const role=await checkWorkspaceAccess(user,generation);
    if(!role||generation!==signInGeneration)return;
    if(recoveryUser===user.id){
      recoveryUser=undefined;
      finishBootstrap(true);
      el<HTMLDialogElement>('resetPasswordDialog').showModal();
      return;
    }
    if(role==='client'&&!hasOrganizerSignup(user)&&!currentProfile&&restoreWorkspaceCache(user))showWorkspace();
    const {data,error}=await supabase.from('portal_profiles').select('id,email,full_name,phone,job_title,staff_role,role,active,frozen_at,removed_at').eq('id',user.id).single();
    if(generation!==signInGeneration)return;
    if(error)throw error;
    if(!data){showToast('Your profile is not ready. Contact the administrator.',true);await supabase.auth.signOut();return;}
    const row=data as DbProfile;
    if(row.id!==user.id||row.role!==role)throw new Error('Account access changed. Please sign in again.');
    if(role==='team'&&mobileDevice()){await denyDevice(user.id);return;}
    if(!row.active||row.removed_at){clearWorkspaceCache(user.id);showToast('This account is inactive. Contact the administrator.',true);await supabase.auth.signOut();return;}
    currentProfile={id:row.id,email:row.email,fullName:row.full_name,phone:row.phone??'',jobTitle:row.job_title??'',staffRole:row.staff_role,role:row.role,active:row.active,frozenAt:row.frozen_at,removedAt:row.removed_at};
    loadReadNotifications();
    if(row.staff_role==='assistant'){
      calls??=organizerCalls(supabase,showToast);
      void calls.check();
      tickets=[];profilesDirectory=[];selectedTicketId='';
      showWorkspace();
      return;
    }
    calls?.close();
    await loadSupabaseData();
    if(currentProfile?.id!==user.id)return;
    subscribeToTicketComments();showWorkspace();startTicketReplySync();
    const linkedTicket=new URLSearchParams(location.search).get('ticket');
    if(linkedTicket&&tickets.some(ticket=>ticket.id===linkedTicket)){
      selectedTicketId=linkedTicket;
      renderTickets();renderDetail();setDetailTab('activity');markTicketRead();
      history.replaceState(null,'',location.pathname);
    }
    const showQuestionnaire=row.role==='client'&&hasOrganizerSignup(user);
    el<HTMLButtonElement>('resumeFilingQuestionnaire').classList.toggle('hidden',!showQuestionnaire);
    if(showQuestionnaire&&!linkedTicket)void taxQuestionnaire?.open(user.id);
  }catch(error){
    if(waitingUser){el<HTMLElement>('waitingStatus').textContent='Reconnecting to check your approval…';return;}
    const showingCached=!el<HTMLElement>('portalApp').classList.contains('hidden');
    if(!showingCached)finishBootstrap(true);
    showToast(showingCached?'Showing recently cached workspace data while reconnecting.':error instanceof Error?error.message:'Unable to load your workspace.',true);
  }finally{workspaceEntryInFlight=false;}
}

function hasOrganizerSignup(user:User):boolean {
  return typeof user.app_metadata?.tax_organizer_signup==='string';
}

function showWorkspace():void {
  if(!currentProfile)return;
  document.body.dataset.role=currentProfile.role;
  const sidebar=el<HTMLElement>('portalSidebar');
  if(currentProfile.role==='client')el<HTMLElement>('portalApp').prepend(sidebar);
  else document.querySelector('.portal-topbar')!.prepend(sidebar);
  document.body.dataset.staff=currentProfile.staffRole||currentProfile.role;
  el<HTMLElement>('authShell').classList.add('hidden');
  el<HTMLElement>('portalApp').classList.remove('hidden');
  finishBootstrap();
  renderProfileIdentity();
  if(!tickets.some((ticket)=>ticket.id===selectedTicketId))selectedTicketId=tickets[0]?.id??'';
  if(currentProfile.staffRole==='assistant'){switchView('leads');return;}
  renderAssigneeOptions();renderUserDirectory();renderAll();
  const destination=currentProfile.role==='admin'&&!new URLSearchParams(location.search).has('ticket')?location.hash:'';
  switchView(destination==='#leads'?'leads':destination==='#reports'?'reports':'tickets');
  if(currentProfile.role==='admin'&&supabase){
    loginAdmin??=staffLogins(supabase,showToast);
    loginAdmin.start();
  }
}

function renderProfileIdentity():void {
  if(!currentProfile)return;
  el<HTMLElement>('profileName').textContent=currentProfile.fullName;
  el<HTMLElement>('profileRole').textContent=`${roleLabel(currentProfile.role)} workspace`;
  el<HTMLElement>('greetingName').textContent=currentProfile.fullName.split(' ')[0];updateLocalGreeting();
  el<HTMLElement>('topbarProfileName').textContent=currentProfile.fullName;el<HTMLElement>('topbarProfileRole').textContent=roleLabel(currentProfile.role);el<HTMLElement>('accountMenuEmail').textContent=currentProfile.email;
  el<HTMLElement>('topbarRole').textContent=`${roleLabel(currentProfile.role)} access`
  document.querySelectorAll<HTMLElement>('.sidebar-profile .avatar,#topbarAvatar').forEach((avatar)=>avatar.textContent=initials(currentProfile!.fullName));
}

async function loadSupabaseData():Promise<void> {
  if(!supabase||!currentProfile||currentProfile.staffRole==='assistant')return;
  const owner=currentProfile;
  const [{data:ticketRows,error:ticketError},{data:profileRows,error:profileError}]=await Promise.all([
    supabase.from('portal_tickets').select('*').order('updated_at',{ascending:false}),
    supabase.from('portal_profiles').select('*'),
  ]);
  if(ticketError)throw ticketError;if(profileError)throw profileError;
  const profiles:Profile[]=((profileRows??[]) as DbProfile[]).map((row)=>({id:row.id,email:row.email,fullName:row.full_name,phone:row.phone??'',jobTitle:row.job_title??'',staffRole:row.staff_role,role:row.role,active:row.active,frozenAt:row.frozen_at,removedAt:row.removed_at}));
  if(owner!==currentProfile)return;
  profilesDirectory=profiles;
  const own=profiles.find(p=>p.id===owner.id);
  if(own){
    Object.assign(owner,{fullName:own.fullName,email:own.email,phone:own.phone,jobTitle:own.jobTitle});
    renderProfileIdentity();
  }
  const profileMap=new Map(profiles.map((profile)=>[profile.id,profile]));profileMap.set(currentProfile.id,currentProfile);
  const rows=((ticketRows??[]) as DbTicket[]).filter(row=>owner.role==='client'?row.requester_id===owner.id:
    owner.staffRole==='reviewer'?row.reviewer_id===owner.id:row.assigned_to===owner.id);
  const ticketIds=rows.map((row)=>row.id);
  const [{data:commentRows,error:commentError},{data:documentRows,error:documentError}]=ticketIds.length?await Promise.all([
    supabase.from('portal_comments').select('*').in('ticket_id',ticketIds).order('created_at',{ascending:false}).order('id',{ascending:false}),
    supabase.from('portal_documents').select('*').in('ticket_id',ticketIds).order('created_at',{ascending:false}),
  ]):[{data:[],error:null},{data:[],error:null}];
  if(commentError)throw commentError;if(documentError)throw documentError;
  if(owner!==currentProfile)return;
  const comments=(commentRows??[]) as DbComment[];const documents=(documentRows??[]) as DbDocument[];
  const unsynced=[];
  for(const comment of comments){
    const key=comment.ticket_id+':'+comment.id;
    if(comment.notification_reads?.length)readNotificationIds.add(key);
    else if(readNotificationIds.has(key))unsynced.push({user_id:owner.id,activity_id:comment.id});
  }
  if(unsynced.length)syncReadReceipts(unsynced);
  tickets=rows.map((row)=>({
    submitted:Boolean(row.submitted_for_review_at),reviewerId:row.reviewer_id??"",id:row.id,number:row.ticket_number,title:row.subject,country:row.country,year:String(row.tax_year),status:row.status,priority:row.priority,requesterId:row.requester_id,
    clientContact:owner.role==='admin'?[row.requester_email||profileMap.get(row.requester_id)?.email,profileMap.get(row.requester_id)?.role==='client'?profileMap.get(row.requester_id)?.phone:''].filter(Boolean).join(' · '):'',
    requesterName:row.requester_name??profileMap.get(row.requester_id)?.fullName??'Client',assigneeId:row.assigned_to??'',assigneeName:row.assigned_to?profileMap.get(row.assigned_to)?.fullName??'Assigned specialist':'Admin queue',updated:formatTime(row.updated_at),description:row.description,
    activities:comments.filter(comment=>comment.ticket_id===row.id).map(comment=>{
      const profileName=profileMap.get(comment.author_id)?.fullName;
      const name=comment.via_email||comment.author_id===row.requester_id&&profileMap.get(comment.author_id)?.role==='client'
        ? row.requester_name||profileName||'Client' : profileName||'User';
      return {id:comment.id,viaEmail:comment.via_email,authorId:comment.author_id,
        author:comment.is_system?'Simplicon':name+(comment.via_email?' · Email':''),
        authorInitials:comment.is_system?'S':initials(name),text:(comment.review_only?'[Reviewer only] ':'')+comment.body,
        time:formatTime(comment.created_at),createdAt:comment.created_at,system:comment.is_system};
    }),
    documents:documents.filter((document)=>document.ticket_id===row.id).map((document)=>({id:document.id,name:document.file_name,size:formatBytes(document.size_bytes),type:(document.review_only?'Reviewer only · ':'')+(document.document_type??'Client upload'),uploadedBy:profileMap.get(document.uploaded_by)?.fullName??'User',uploadedById:document.uploaded_by,createdAt:formatTime(document.created_at),storagePath:document.storage_path})),
  }));
  if(!tickets.some(t=>t.id===selectedTicketId)){
    closePreview();el<HTMLDialogElement>('filingBankDialog').close();
    selectedTicketId=tickets.find(t=>inQueue(t,activeFilter))?.id??'';
  }
  persistWorkspaceCache();
}

function renderAll():void { renderCounts();renderTickets();renderDetail();renderGlobalDocuments();renderNotifications(); }

function renderCounts():void {
  const active=tickets.filter((ticket)=>!isCompleted(ticket.status)).length;
  const complete=tickets.filter((ticket)=>isCompleted(ticket.status)).length;
  const documents=tickets.reduce((sum,ticket)=>sum+ticket.documents.length,0);
  el<HTMLElement>('ticketNavCount').textContent=String(tickets.length);el<HTMLElement>('documentNavCount').textContent=String(documents);

  const filterButtons=document.querySelectorAll<HTMLButtonElement>('[data-filter]');
  [tickets.length,active,complete].forEach((count,index)=>{const badge=filterButtons[index]?.querySelector('span');if(badge)badge.textContent=String(count);});
}

function inQueue(ticket:Ticket,queue:string):boolean {
  switch(queue){
    case 'unread':return ticket.activities.some(a=>(a.authorId!==currentProfile?.id||a.viaEmail&&currentProfile?.role==='admin')&&!readNotificationIds.has(ticket.id+':'+a.id));
    case 'priority':return ['High','Urgent'].includes(ticket.priority)&&!isCompleted(ticket.status);
    case 'review':return Boolean(ticket.submitted)||ticket.status.includes('review');
    case 'waiting':return ['waiting_for_client','waiting_on_client'].includes(ticket.status);
    case 'complete':case 'closed':return isCompleted(ticket.status);
    case 'active':return !isCompleted(ticket.status);
    default:return true;
  }
}
function queueBadges(){
  document.querySelectorAll<HTMLButtonElement>('[data-queue]').forEach(b=>{
    b.querySelector('b')!.textContent=String(tickets.filter(t=>inQueue(t,b.dataset.queue!)).length);
    const chosen=activeFilter===b.dataset.queue;
    b.classList.toggle('active',chosen);
    b.setAttribute('aria-pressed',String(chosen));
  });
}
function chooseQueue(queue:string){
  activeFilter=queue;
  el<HTMLInputElement>('ticketSearch').value='';
  switchView('tickets');
  const first=tickets.find(t=>inQueue(t,queue));
  if(!tickets.some(t=>t.id===selectedTicketId&&inQueue(t,queue)))selectedTicketId=first?.id||'';
  renderTickets();renderDetail();setDetailTab('activity');
}
function renderTickets():void {
  renderIntakeDraft();
  const search=el<HTMLInputElement>('ticketSearch').value.trim().toLowerCase();
  const visible=tickets.filter(t=>inQueue(t,activeFilter)&&[t.title,t.number,t.requesterName,t.year,t.assigneeName].join(' ').toLowerCase().includes(search));
  document.querySelectorAll<HTMLButtonElement>('[data-filter]').forEach(b=>b.classList.toggle('active',activeFilter===b.dataset.filter));
  const queue=document.querySelector<HTMLButtonElement>('[data-queue="'+activeFilter+'"]');
  if(!el<HTMLElement>('ticketsView').classList.contains('hidden')){
    el<HTMLElement>('deskHeading').textContent=queue?.querySelector('span:last-of-type')?.textContent||'Tickets';
    document.querySelector('[data-view=tickets]')?.classList.add('active');
  }
  queueBadges();
  ticketList.innerHTML=visible.map((ticket)=>`<button class="ticket-item ${ticket.id===selectedTicketId?'active':''}" data-ticket-id="${ticket.id}"><span class="country-chip">${currentProfile?.role==='client'?countryCode(ticket.country):escapeHtml(initials(ticket.requesterName))}</span><span class="ticket-summary"><span class="ticket-summary-row"><small>${escapeHtml(ticket.number)}</small><b class="mini-priority ${ticket.priority.toLowerCase()}">${escapeHtml(ticket.priority)}</b></span><strong class="team-only queue-client">${escapeHtml(ticket.requesterName)}</strong><h3>${escapeHtml(ticket.title)}</h3><p><span class="status-dot ${isCompleted(ticket.status)?'complete':''}"></span>${ticket.submitted?'Submitted for review':statusLabel(ticket.status)} · ${ticket.year}</p></span><time class="ticket-time">${escapeHtml(ticket.updated)}</time></button>`).join('')||'<div class="empty-state"><h3>No requests in this queue</h3><p>Only tickets available to your role appear here.</p></div>';
  ticketList.querySelectorAll<HTMLButtonElement>('[data-ticket-id]').forEach((button)=>button.addEventListener('click',()=>{selectedTicketId=button.dataset.ticketId??'';renderTickets();renderDetail();setDetailTab('activity');markTicketRead();if(matchMedia('(max-width:860px)').matches)el<HTMLElement>('ticketPanel').scrollIntoView({block:'start'});}));
}

function canDeleteDocument(document:TicketDocument):boolean { return currentProfile?.role==='admin'||(currentProfile?.role==='client'&&document.uploadedById===currentProfile.id); }

function documentMarkup(document:TicketDocument):string {
  const actionable=currentProfile?.role==='team'||Boolean(document.storagePath);
  const deleteAction=canDeleteDocument(document)?`<button class="document-action danger" data-delete-id="${document.id}">Delete</button>`:'';
  return `<article class="document-item"><span class="document-file-icon">${fileLabel(document.name)}</span><div><strong>${escapeHtml(document.name)}</strong><small>${escapeHtml(document.size)} · ${escapeHtml(document.uploadedBy)}${document.createdAt?` · ${escapeHtml(document.createdAt)}`:''}</small></div><span class="document-type-badge">${escapeHtml(document.type)}</span><div class="document-row-actions"><button class="document-action" data-download-id="${document.id}" ${actionable?'':'disabled'}>${actionable?fileAction():'Preview'}</button>${deleteAction}</div></article>`;
}

const commentDrafts=new Map<string,string>();
function renderDetail():void {
  const editor=el<HTMLTextAreaElement>('commentInput');
  const prior=editor.dataset.ticket;
  if(prior!==selectedTicketId){
    if(prior&&editor.value)commentDrafts.set(prior,editor.value);
    editor.value=commentDrafts.get(selectedTicketId)||'';
    commentDrafts.delete(selectedTicketId);
    editor.dataset.ticket=selectedTicketId;
  }
  const ticket=selectedTicket();
  const details=el<HTMLDialogElement>('clientDetailsDialog');
  if(details.open && details.dataset.ticket!==ticket?.id)details.close();
  const canReviewBank=canViewBankDetails(ticket);
  el<HTMLButtonElement>('viewFilingBankDetails').classList.toggle('hidden',!canReviewBank);
  if(!canReviewBank)el<HTMLDialogElement>('filingBankDialog').close();
  ticketEmpty.classList.toggle('hidden',Boolean(ticket));ticketDetail.classList.toggle('hidden',!ticket);if(!ticket){
    activityList.replaceChildren();documentList.replaceChildren();
    for(const id of ['detailRequester','detailTitle','detailDescription','clientContact'])el<HTMLElement>(id).textContent='';
    return;
  }
  el<HTMLElement>('detailId').textContent=ticket.number;el<HTMLElement>('detailTitle').textContent=ticket.title;el<HTMLElement>('detailStatus').textContent=statusLabel(ticket.status);el<HTMLElement>('detailCountry').textContent=ticket.country;el<HTMLElement>('detailYear').textContent=ticket.year;el<HTMLElement>('detailAssignee').textContent=ticket.assigneeName||'Admin queue';el<HTMLElement>('detailRequester').textContent=ticket.requesterName;el<HTMLElement>('detailDescription').textContent=ticket.description;el<HTMLElement>('documentCount').textContent=String(ticket.documents.length);
  el<HTMLElement>('clientContact').textContent=currentProfile?.role==='admin'?ticket.clientContact||'':'';
  const reply=currentProfile?.role==='admin'||currentProfile?.staffRole==='reviewer';
  el<HTMLTextAreaElement>('commentInput').placeholder=reply?'Reply to client via support@simplicontax.com…':currentProfile?.staffRole==='preparer'?'Write to reviewer…':'Add a comment or ask a question…';
  const priority=el<HTMLElement>('detailPriority');priority.textContent=ticket.priority;priority.className=`priority-badge ${ticket.priority.toLowerCase()}`;
  activityList.innerHTML=ticket.activities.map((activity)=>`<article class="activity-item"><span class="activity-icon ${activity.system?'system':''}">${escapeHtml(activity.authorInitials)}</span><div><p><strong>${escapeHtml(activity.author)}</strong> ${escapeHtml(activity.text)}</p><time>${escapeHtml(activity.time)}</time></div></article>`).join('')||'<div class="empty-state"><p>No activity yet.</p></div>';
  documentList.innerHTML=ticket.documents.map(documentMarkup).join('')||'<div class="empty-state"><h3>No documents yet</h3><p>Upload the first file below.</p></div>';
  documentList.querySelectorAll<HTMLButtonElement>('[data-download-id]').forEach((button)=>button.addEventListener('click',()=>void openTicketDocument(button.dataset.downloadId??'',button)));
  documentList.querySelectorAll<HTMLButtonElement>('[data-delete-id]').forEach((button)=>button.addEventListener('click',()=>openDocumentDelete(button.dataset.deleteId??'')));
  const preparer=currentProfile?.staffRole==='preparer';
  const canAssign=currentProfile?.role==='admin'||currentProfile?.staffRole==='reviewer';
  el<HTMLElement>('ticketAssignment').classList.toggle('hidden',!canAssign);
  const handoff=el<HTMLElement>('reviewHandoff');
  handoff.classList.toggle('hidden',!preparer&&!ticket.submitted);
  const reviewer=profilesDirectory.find(p=>p.id===ticket.reviewerId);
  const submit=el<HTMLButtonElement>('submitReview');
  submit.classList.toggle('hidden',!preparer||Boolean(ticket.submitted)||isCompleted(ticket.status));
  submit.disabled=!reviewer?.active;
  el<HTMLElement>('handoffLabel').textContent=ticket.submitted?
    (preparer?'Submitted to '+(reviewer?.fullName||'reviewer'):'Ready for your review'):
    reviewer?'Reviewer · '+reviewer.fullName:'Awaiting reviewer assignment';
  el<HTMLSelectElement>('reviewerSelect').value=ticket.reviewerId;
  el<HTMLSelectElement>('assigneeSelect').value=ticket.assigneeId;syncAssignmentControls();el<HTMLSelectElement>('statusSelect').value=workflowStatusValue(ticket.status);el<HTMLSelectElement>('prioritySelect').value=ticket.priority;
}

const bankReviewFields = {
  reviewFilingBankName: 'bankName',
  reviewFilingAccountType: 'accountType',
  reviewFilingRoutingNumber: 'routingNumber',
  reviewFilingAccountNumber: 'accountNumber',
} as const;

function canViewBankDetails(ticket:Ticket|undefined):boolean {
  const staff=currentProfile;
  if(!staff?.active||staff.removedAt||ticket?.title!=='U.S. tax filing questionnaire')return false;
  return (staff.role==='admin'&&ticket.assigneeId===staff.id)
    ||(staff.role==='team'&&staff.staffRole==='reviewer'&&ticket.reviewerId===staff.id);
}

async function viewFilingBankDetails():Promise<void> {
  const ticket=selectedTicket();
  const staffId=currentProfile?.id;
  if(!ticket||!staffId||!supabase||!canViewBankDetails(ticket))return;
  const ticketId=ticket.id;
  const button=el<HTMLButtonElement>('viewFilingBankDetails');
  setButtonLoading(button,true,'Opening…');
  try{
    const {data:{session}}=await supabase.auth.getSession();
    if(session?.user.id!==staffId)return;
    const query=new URLSearchParams({ticket:ticketId});
    const response=await fetch(`/api/tax-filing-bank?${query}`,{headers:{Authorization:`Bearer ${session.access_token}`},cache:'no-store'});
    const details=await response.json();
    if(selectedTicket()?.id!==ticketId||currentProfile?.id!==staffId||!canViewBankDetails(selectedTicket()))return;
    if(!response.ok){showToast(details.error||'Bank details are unavailable.',true);return;}
    for(const [id,key] of Object.entries(bankReviewFields))el<HTMLElement>(id).textContent=details[key];
    el<HTMLDialogElement>('filingBankDialog').showModal();
  }catch{
    showToast('Bank details are unavailable.',true);
  }finally{
    setButtonLoading(button,false);
  }
}

function renderAssigneeOptions():void {
  const owners=el<HTMLSelectElement>('assigneeSelect');
  const reviewers=el<HTMLSelectElement>('reviewerSelect');
  owners.replaceChildren(new Option('Select owner',''));
  reviewers.replaceChildren(new Option('Choose reviewer',''));
  if(currentProfile?.role!=='admin'&&currentProfile?.staffRole!=='reviewer')return;
  for(const person of profilesDirectory){
    if(!person.active||person.removedAt)continue;
    if(person.staffRole==='reviewer')reviewers.add(new Option(person.fullName,person.id));
    if(person.staffRole==='preparer'||person.role==='admin')
      owners.add(new Option(person.fullName+(person.role==='admin'?' · Admin':''),person.id));
  }
}
function syncAssignmentControls(){
  const id=el<HTMLSelectElement>('assigneeSelect').value;
  const admin=profilesDirectory.some(p=>p.id===id&&p.role==='admin');
  const reviewers=el<HTMLSelectElement>('reviewerSelect');
  reviewers.disabled=admin;
  if(admin)reviewers.value='';
  reviewers.options[0].textContent=admin?'Admin owns ticket':'Choose reviewer';
  const ticket=selectedTicket();
  el<HTMLButtonElement>('assignButton').disabled=!id||(!admin&&!reviewers.value)||
    (ticket?.assigneeId===id&&ticket.reviewerId===reviewers.value);
}

function renderUserDirectory():void {
  if(currentProfile?.role!=='admin'){el<HTMLElement>('userPageList').replaceChildren();return;}
  const clients=profilesDirectory.filter((profile)=>profile.role==='client'&&!profile.removedAt);
  const team=profilesDirectory.filter((profile)=>profile.role!=='client'&&!profile.removedAt);
  el<HTMLElement>('clientDirectoryCount').textContent=String(clients.length);el<HTMLElement>('teamDirectoryCount').textContent=String(team.length);
  document.querySelectorAll<HTMLButtonElement>('[data-user-tab]').forEach((button)=>button.classList.toggle('active',button.dataset.userTab===activeUserDirectoryTab));
  const query=el<HTMLInputElement>('peopleSearch').value.toLowerCase().trim();
  const visible=(activeUserDirectoryTab==='clients'?clients:team).filter(p=>[p.fullName,p.email,p.phone,p.jobTitle,accessNames[p.staffRole??p.role]].join(' ').toLowerCase().includes(query));
  el<HTMLElement>('userPageList').innerHTML=visible.map((profile)=>{
    const status=profile.active?'Active':profile.frozenAt?'Frozen':'Inactive';
    const canChange=profile.active&&profile.role!=='client'&&profile.id!==currentProfile?.id&&profile.email.toLowerCase()!=='info@simplicontax.com';
    const change=canChange?`<button data-access="${profile.id}">Change role</button>`:'';
    const access=profile.role==='team'?`<button data-user-action="${profile.active?'freeze':'unfreeze'}" data-user-id="${profile.id}">${profile.active?'Freeze':'Restore'}</button><button class="danger" data-user-action="remove" data-user-id="${profile.id}">Remove</button>`:'';
    const actions=`<div class="user-card-actions"><button type="button" data-edit-profile="${profile.id}">Edit profile</button>${change}${access}</div>`;
    return `<article class="user-directory-card"><span class="avatar">${escapeHtml(initials(profile.fullName))}</span><div class="user-card-copy"><span>${profile.role==='client'?'Client account':accessNames[profile.staffRole??profile.role]}</span><strong>${escapeHtml(profile.fullName)}</strong><small>${escapeHtml(profile.email)}</small><p>${escapeHtml(profile.phone||'No phone provided')}</p>${profile.jobTitle?`<p>${escapeHtml(profile.jobTitle)}</p>`:''}</div><b class="user-state ${status.toLowerCase()}">${status}</b>${actions}</article>`;
  }).join('')||`<div class="empty-state"><h3>No ${activeUserDirectoryTab==='clients'?'clients':'Team members'} yet</h3><p>${activeUserDirectoryTab==='clients'?'Client accounts will appear after registration.':'Invite the first specialist to create their account.'}</p></div>`;
  el<HTMLElement>('userPageList').querySelectorAll<HTMLButtonElement>('[data-edit-profile]').forEach(button=>{
    button.onclick=()=>openProfile(button.dataset.editProfile);
  });
  document.querySelectorAll<HTMLButtonElement>('[data-access]').forEach(button=>button.onclick=()=>{
    const member=team.find(m=>m.id===button.dataset.access);
    if(!member)return;
    const dialog=el<HTMLDialogElement>('roleDialog');
    const select=el<HTMLSelectElement>('changeRole');
    select.innerHTML=el<HTMLSelectElement>('teamRole').innerHTML;
    select.value=member.staffRole??member.role;
    el<HTMLElement>('roleTarget').textContent=member.fullName+' · '+member.email;
    el<HTMLButtonElement>('saveRole').onclick=async()=>{
      if(!supabase||!select.value)return;
      const save=el<HTMLButtonElement>('saveRole');
      save.disabled=true;
      try{
        const {error}=await supabase.rpc('set_staff_role',{member:member.id,access_role:select.value});
        if(error){el<HTMLElement>('roleTarget').textContent=error.message;return;}
        dialog.close();
        await loadSupabaseData();renderAssigneeOptions();renderUserDirectory();renderAll();showToast('Role updated.');
      }finally{save.disabled=false;}
    };
    dialog.showModal();
  });
  el<HTMLElement>('userPageList').querySelectorAll<HTMLButtonElement>('[data-user-action]').forEach((button)=>button.addEventListener('click',()=>openUserAction(button.dataset.userId??'',button.dataset.userAction as 'freeze'|'unfreeze'|'remove')));
}

function openUserAction(memberId:string,action:'freeze'|'unfreeze'|'remove'):void {
  const member=profilesDirectory.find((profile)=>profile.id===memberId&&profile.role==='team');if(!member)return;
  pendingUserAction={memberId,action};
  const copy={freeze:{title:`Freeze ${member.fullName}?`,message:'Their login will be blocked immediately. Existing ticket history remains unchanged.',confirm:'Freeze access'},unfreeze:{title:`Restore ${member.fullName}?`,message:'Their login will be restored and they can access assigned tickets again.',confirm:'Restore access'},remove:{title:`Remove ${member.fullName}?`,message:'Access will be permanently revoked and assigned tickets will return to the administrator queue. Historical activity remains attributed to this user.',confirm:'Remove member'}}[action];
  el<HTMLElement>('userActionTitle').textContent=copy.title;el<HTMLElement>('userActionMessage').textContent=copy.message;const confirm=el<HTMLButtonElement>('confirmUserAction');confirm.textContent=copy.confirm;confirm.classList.toggle('danger-button',action==='remove');el<HTMLDialogElement>('userActionDialog').showModal();
}

async function manageTeamMember():Promise<void> {
  if(!pendingUserAction||currentProfile?.role!=='admin')return;
  if(!supabase){showToast('The secure workspace is unavailable.',true);return;}
  const {memberId,action}=pendingUserAction;const member=profilesDirectory.find((profile)=>profile.id===memberId);if(!member)return;
  const button=el<HTMLButtonElement>('confirmUserAction');setButtonLoading(button,true,action==='remove'?'Removing…':'Updating…');
  try{
    const {data,error}=await supabase.functions.invoke('manage-team-member',{body:{targetUserId:memberId,action}});
    if(error){showToast(error.message,true);return;}
    const message=String((data as {message?:string})?.message??'Team access updated.');
    await loadSupabaseData();renderAssigneeOptions();renderUserDirectory();renderAll();el<HTMLDialogElement>('userActionDialog').close();pendingUserAction=null;showToast(message);
  }finally{setButtonLoading(button,false);}
}

function renderGlobalDocuments():void {
  const query=el<HTMLInputElement>('documentSearch').value.trim().toLowerCase();
  const rows=tickets.flatMap((ticket)=>ticket.documents.map((document)=>({ticket,document}))).filter(({ticket,document})=>!query||`${ticket.number} ${ticket.title} ${ticket.requesterName} ${document.name} ${document.type}`.toLowerCase().includes(query));
  el<HTMLElement>('globalDocumentList').innerHTML=rows.map(({ticket,document})=>{const deleteAction=canDeleteDocument(document)?`<button class="danger" data-global-delete="${document.id}">Delete</button>`:'';return `<article class="global-document-row"><span class="document-file-icon">${fileLabel(document.name)}</span><div><strong>${escapeHtml(document.name)}</strong><small>${escapeHtml(ticket.number)} · ${escapeHtml(ticket.title)} · ${escapeHtml(document.uploadedBy)}</small></div><span class="document-type-badge">${escapeHtml(document.type)}</span><div class="global-document-actions"><button data-open-ticket="${ticket.id}">Open ticket</button><button data-global-download="${document.id}" ${currentProfile?.role==='team'||document.storagePath?'':'disabled'}>${currentProfile?.role==='team'||document.storagePath?fileAction():'Preview'}</button>${deleteAction}</div></article>`;}).join('')||'<div class="empty-state"><h3>No documents found</h3><p>Upload a document to an authorized ticket or change your search.</p></div>';
  document.querySelectorAll<HTMLButtonElement>('[data-open-ticket]').forEach((button)=>button.addEventListener('click',()=>{selectedTicketId=button.dataset.openTicket??'';switchView('tickets');renderTickets();renderDetail();setDetailTab('documents');markTicketRead();}));
  document.querySelectorAll<HTMLButtonElement>('[data-global-download]').forEach((button)=>button.addEventListener('click',()=>void openTicketDocument(button.dataset.globalDownload??'',button)));
  document.querySelectorAll<HTMLButtonElement>('[data-global-delete]').forEach((button)=>button.addEventListener('click',()=>openDocumentDelete(button.dataset.globalDelete??'')));
}

function recentNotificationEntries():{ticket:Ticket;activity:Activity}[] { return tickets.flatMap((ticket)=>ticket.activities.filter((activity)=>(activity.authorId!==currentProfile?.id||activity.viaEmail&&currentProfile?.role==='admin')).map((activity)=>({ticket,activity}))).sort((a,b)=>Date.parse(b.activity.createdAt)-Date.parse(a.activity.createdAt)||b.activity.id.localeCompare(a.activity.id)); }
function notificationStorageKey():string { return `simplicon-read-notifications:${currentProfile?.id??'guest'}`; }
function loadReadNotifications():void {
  readNotificationIds.clear();
  try{const saved=JSON.parse(localStorage.getItem(notificationStorageKey())??'[]') as unknown;if(Array.isArray(saved))saved.filter((key):key is string=>typeof key==='string').forEach((key)=>readNotificationIds.add(key));}catch{localStorage.removeItem(notificationStorageKey());}
}

function closeNotifications():void {
  const panel=el<HTMLElement>('notificationDialog');
  if(panel.matches(':popover-open'))panel.hidePopover();
}

function wireNotifications():void {
  const bell=el<HTMLButtonElement>('notificationsButton');
  const panel=el<HTMLElement>('notificationDialog');
  const list=el<HTMLElement>('notificationList');
  function align(){
    const rect=bell.getBoundingClientRect();
    if(rect.bottom<=0||rect.top>=innerHeight){closeNotifications();return;}
    const width=document.documentElement.clientWidth;
    const edge=Math.min(10,width/2);
    const left=Math.max(edge,Math.min(rect.right-panel.offsetWidth,width-panel.offsetWidth-edge));
    const top=rect.bottom+10;
    panel.style.left=left+'px';
    panel.style.top=top+'px';
    panel.style.maxHeight=Math.max(0,innerHeight-top-edge)+'px';
  }
  panel.addEventListener('beforetoggle',event=>{
    const opening=(event as ToggleEvent).newState==='open';
    bell.setAttribute('aria-expanded',String(opening));
    if(opening){
      closeAccountMenu();
      renderNotifications();
      requestAnimationFrame(()=>{if(panel.matches(':popover-open')){align();list.scrollTop=0;}});
    }
  });
  panel.addEventListener('toggle',()=>{
    if(panel.matches(':popover-open')){
      align();
      window.addEventListener('resize',align);
      window.addEventListener('scroll',align,{passive:true});
    }else{
      window.removeEventListener('resize',align);
      window.removeEventListener('scroll',align);
    }
  });
  document.addEventListener('focusin',event=>{
    if(event.target!==bell&&!panel.contains(event.target as Node))closeNotifications();
  });
  el<HTMLButtonElement>('markAllReadButton').addEventListener('click',markAllNotificationsRead);
  list.addEventListener('click',event=>{
    const row=(event.target as Element).closest<HTMLButtonElement>('[data-notification-ticket]');
    if(!row)return;
    closeNotifications();
    const ticket=tickets.find(t=>t.id===row.dataset.notificationTicket);
    if(!ticket)return;
    selectedTicketId=ticket.id;
    chooseQueue('all');
    markTicketRead();
    const target=el<HTMLElement>('ticketPanel');
    target.tabIndex=-1;
    target.focus({preventScroll:true});
    target.scrollIntoView({block:'start'});
    activityList.scrollTop=0;
  });
  panel.querySelectorAll<HTMLButtonElement>('[data-view-shortcut]').forEach(button=>{
    button.onclick=()=>{
      closeNotifications();
      if(button.dataset.viewShortcut==='tickets')chooseQueue('all');
      else switchView('documents');
    };
  });
}

function renderNotifications():void {
  const isRead=({ticket,activity}:ReturnType<typeof recentNotificationEntries>[number])=>readNotificationIds.has(ticket.id+':'+activity.id);
  queueBadges();
  const updates=recentNotificationEntries().sort((a,b)=>Number(isRead(a))-Number(isRead(b)));
  const unread=updates.filter(({ticket,activity})=>!readNotificationIds.has(`${ticket.id}:${activity.id}`));
  el<HTMLElement>('notificationCountLabel').textContent=unread.length?`${unread.length} unread`:'All caught up';
  const markButton=el<HTMLButtonElement>('markAllReadButton');markButton.disabled=unread.length===0;markButton.textContent=unread.length?'Mark all as read':'All read';
  el<HTMLElement>('notificationList').innerHTML=updates.map(({ticket,activity})=>{const key=`${ticket.id}:${activity.id}`;return `<button type="button" class="${readNotificationIds.has(key)?'':'unread'}" data-notification-ticket="${ticket.id}" data-notification-key="${key}"><span class="activity-icon ${activity.system?'system':''}">${escapeHtml(activity.authorInitials)}</span><div><strong>${escapeHtml(ticket.number)} · ${escapeHtml(activity.author)}</strong><p>${escapeHtml(activity.text)}</p><small>${escapeHtml(activity.time)} · ${escapeHtml(ticket.country)}</small></div><span class="notification-status">${escapeHtml(statusLabel(ticket.status))}</span></button>`;}).join('')||'<div class="empty-state"><h3>No notifications yet</h3><p>Ticket updates and document activity will appear here.</p></div>';
  const notificationBadge=el<HTMLElement>('notificationDot');
  notificationBadge.textContent=unread.length>99?'99+':String(unread.length);
  notificationBadge.classList.toggle('hidden',unread.length===0);
  el<HTMLButtonElement>('notificationsButton').setAttribute('aria-label',unread.length?`Notifications, ${unread.length} unread update${unread.length===1?'':'s'}`:'Notifications, no unread updates');

}

function persistReadNotifications():void {
  try{localStorage.setItem(notificationStorageKey(),JSON.stringify([...readNotificationIds]));}catch{/* Database receipts still work. */}
}
let explicitlyOpened='';
function markTicketRead():void {
  explicitlyOpened=selectedTicketId;
  markUpdates(selectedTicketId);
}
window.addEventListener('online',()=>void refreshTicketData());
function markAllNotificationsRead():void { markUpdates(); }
function markUpdates(ticketId?:string):void {
  if(!currentProfile||!supabase)return;
  const user_id=currentProfile.id;
  const receipts=[];
  for(const {ticket,activity} of recentNotificationEntries()){
    const key=ticket.id+':'+activity.id;
    if((ticketId&&ticket.id!==ticketId)||readNotificationIds.has(key))continue;
    readNotificationIds.add(key);
    receipts.push({user_id,activity_id:activity.id});
  }
  persistReadNotifications();
  renderNotifications();
  if(activeFilter==='unread')renderTickets();
  if(receipts.length)syncReadReceipts(receipts);
}
function syncReadReceipts(receipts:{user_id:string;activity_id:string}[]):void {
  const user_id=receipts[0].user_id;
  void supabase?.from('notification_reads')
    .upsert(receipts,{onConflict:'user_id,activity_id',ignoreDuplicates:true})
    .then(({error})=>{
      if(error&&currentProfile?.id===user_id)showToast('Read status is local. Could not sync it to other devices.',true);
    });
}
window.addEventListener('storage',event=>{
  if(!currentProfile||event.key!==notificationStorageKey()||!event.newValue)return;
  try{
    const ids=JSON.parse(event.newValue);
    if(Array.isArray(ids))for(const id of ids)if(typeof id==='string')readNotificationIds.add(id);
    renderNotifications();
  }catch{/* Ignore malformed local data. */}
});

function switchView(view:WorkspaceView):void {
  const assistant=currentProfile?.staffRole==='assistant';
  const admin=currentProfile?.role==='admin';
  if(!currentProfile || (assistant && view!=='leads'&&view!=='calls') || (view==='calls'&&!assistant) || (view==='leads'&&!assistant&&!admin))return;
  if(view==='reports'&&!admin)return;
  if(!el('leadsView').classList.contains('hidden') && leads && !leads.leave(()=>switchView(view)))return;
  if(view==='reports'&&supabase){
    reporting??=reports(supabase);reporting.open();
  }else reporting?.close();
  if(view==='calls')calls?.open();
  if(view==='leads' && supabase){
    leads??=createLeadDesk(supabase,admin,showToast);
    void leads.open();
  }
  if((view==='users'||view==='logins')&&currentProfile?.role!=='admin'){showToast('Only the administrator can manage users.',true);return;}
  document.querySelectorAll<HTMLElement>('.workspace-view').forEach((panel)=>panel.classList.toggle('hidden',panel.id!==`${view}View`));
  document.querySelectorAll<HTMLButtonElement>('[data-view]').forEach((button)=>button.classList.toggle('active',button.dataset.view===view));
  const heading=({tickets:'Tickets',documents:'Documents',users:'Users and access',logins:'Staff sign-ins',intake:'Getting started',calls:'Questionnaires',leads:'Leads',reports:'Reports'})[view];
  document.title=heading+' | Simplicon Tax';
  el<HTMLElement>('deskHeading').textContent=heading;
  if(view==='logins')void loginAdmin?.refresh();
  queueBadges();
  if(view==='documents')renderGlobalDocuments();if(view==='users')renderUserDirectory();
  el<HTMLElement>('portalSidebar').classList.remove('open');
}

function setDetailTab(tab:'activity'|'documents'):void {
  const documents=tab==='documents';
  document.querySelectorAll<HTMLButtonElement>('[data-detail-tab]').forEach((button)=>button.classList.toggle('active',button.dataset.detailTab===tab));
  el<HTMLElement>('activityPanel').classList.toggle('hidden',documents);el<HTMLElement>('documentsPanel').classList.toggle('hidden',!documents);
}

function findDocument(id:string):TicketDocument|undefined { return tickets.flatMap((ticket)=>ticket.documents).find((document)=>document.id===id); }
function findDocumentContext(id:string):{ticket:Ticket;document:TicketDocument}|undefined { for(const ticket of tickets){const document=ticket.documents.find((item)=>item.id===id);if(document)return{ticket,document};}return undefined; }

function fileAction():string {
  return currentProfile?.role==='team'?'View':'Download';
}
async function openTicketDocument(id:string,button?:HTMLButtonElement):Promise<void> {
  const document=findDocument(id);if(!document)return;
  if(!supabase||(!document.storagePath&&currentProfile?.role!=='team')){showToast('The secure document path is unavailable.',true);return;}
  if(!currentProfile||currentProfile.staffRole==='assistant')return;
  if(currentProfile.role==='team'){
    await previewDocument(supabase,id,document.name);
    return;
  }
  if(button)setButtonLoading(button,true,'Preparing…');
  try{const {data,error}=await supabase.storage.from('ticket-documents').createSignedUrl(document.storagePath!,120,{download:document.name});
    if(error||!data?.signedUrl){showToast(error?.message??'Unable to create a secure download link.',true);return;}
    const link=window.document.createElement('a');link.href=data.signedUrl;link.target='_blank';link.rel='noopener noreferrer';link.click();
  }finally{if(button)setButtonLoading(button,false);}
}

function openDocumentDelete(id:string):void {
  const context=findDocumentContext(id);if(!context||!canDeleteDocument(context.document)){showToast('You do not have permission to delete this document.',true);return;}
  pendingDeleteDocumentId=id;el<HTMLElement>('documentDeleteMessage').textContent=`${context.document.name} will be permanently deleted. This action cannot be undone.`;el<HTMLDialogElement>('documentDeleteDialog').showModal();
}

async function deleteDocument():Promise<void> {
  const context=findDocumentContext(pendingDeleteDocumentId);if(!context||!currentProfile||!canDeleteDocument(context.document)){showToast('You do not have permission to delete this document.',true);return;}
  if(!supabase){showToast('The secure workspace is unavailable.',true);return;}
  const {ticket,document}=context;const ticketId=ticket.id;const button=el<HTMLButtonElement>('confirmDocumentDelete');setButtonLoading(button,true,'Deleting…');
  try{
    if(!document.storagePath){showToast('The secure document path is unavailable.',true);return;}
    const {error:storageError}=await supabase.storage.from('ticket-documents').remove([document.storagePath]);if(storageError){showToast(storageError.message,true);return;}
    const {error:metadataError}=await supabase.from('ticket_documents').delete().eq('id',document.id);if(metadataError){showToast(metadataError.message,true);return;}
    const {error:commentError}=await supabase.from('ticket_comments').insert({ticket_id:ticketId,author_id:currentProfile.id,body:`Deleted document ${document.name}.`,is_system:false});if(commentError)console.warn('Document deletion activity could not be recorded',commentError);
    await loadSupabaseData();selectedTicketId=ticketId;const notified=await notifyTicketParticipants(ticketId);pendingDeleteDocumentId='';el<HTMLDialogElement>('documentDeleteDialog').close();renderAll();showToast(notified?'Document deleted permanently.':'Document deleted, but the email notification could not be sent.',!notified);
  }finally{setButtonLoading(button,false);}
}
function validateFile(file:File):string|null {
  const extension=file.name.split('.').pop()?.toLowerCase()??'';
  if(file.type.toLowerCase().startsWith('video/')||blockedMimeTypes.has(file.type.toLowerCase())||blockedExtensions.has(extension))return `${file.name} is blocked because video, executable, script, or active-content files are not accepted.`;
  if(file.size>50*1024*1024)return `${file.name} is larger than the 50 MB limit.`;
  return null;
}

async function handleFiles(files:FileList|File[]):Promise<void> {
  const ticket=selectedTicket();if(!ticket||!currentProfile){showToast('Select a ticket before uploading.',true);return;}
  if(!supabase){showToast('The secure workspace is unavailable.',true);return;}
  const list=Array.from(files);if(!list.length)return;
  if(currentProfile.role!=='client'&&!documentType.value){showToast('Choose a document type before uploading.',true);documentType.focus();return;}
  const invalid=list.map(validateFile).find(Boolean);if(invalid){showToast(invalid,true);fileInput.value='';return;}
  const progress=el<HTMLElement>('uploadProgress');const progressText=el<HTMLElement>('uploadProgressText');const browseButton=el<HTMLButtonElement>('browseButton');progress.classList.remove('hidden');progressText.textContent=`Uploading ${list.length} file${list.length===1?'':'s'} securely…`;browseButton.disabled=true;
  const type=currentProfile.role==='client'?'Client upload':documentType.value;const ticketId=ticket.id;
  try{for(const file of list){
    const storagePath=`${ticketId}/${crypto.randomUUID()}-${file.name.replace(/[^a-zA-Z0-9._-]/g,'-')}`;
    const {error:uploadError}=await supabase.storage.from('ticket-documents').upload(storagePath,file,{upsert:false,contentType:file.type||'application/octet-stream'});
    if(uploadError){showToast(uploadError.message,true);return;}
    const {error}=await supabase.from('ticket_documents').insert({ticket_id:ticketId,uploaded_by:currentProfile.id,storage_path:storagePath,file_name:file.name,mime_type:file.type||'application/octet-stream',size_bytes:file.size,document_type:currentProfile.role==='client'?null:type});
    if(error){await supabase.storage.from('ticket-documents').remove([storagePath]);showToast(error.message,true);return;}
  }
  await loadSupabaseData();selectedTicketId=ticketId;const notified=await notifyTicketParticipants(ticketId);
  fileInput.value='';documentType.value='';renderAll();setDetailTab('documents');showToast(notified?`${list.length} document${list.length===1?'':'s'} added to ${ticket.number}.`:`Documents added, but the email notification could not be sent.`,!notified);}finally{progress.classList.add('hidden');browseButton.disabled=false;}
}

async function assignTicket():Promise<void> {
  if(!supabase||!currentProfile||(currentProfile.role!=='admin'&&currentProfile.staffRole!=='reviewer'))return;
  const ticket=selectedTicket();
  const owner=profilesDirectory.find(p=>p.id===el<HTMLSelectElement>('assigneeSelect').value);
  const reviewer=el<HTMLSelectElement>('reviewerSelect').value||null;
  if(!ticket||!owner||(!reviewer&&owner.role!=='admin'))return;
  const button=el<HTMLButtonElement>('assignButton');
  setButtonLoading(button,true,'Saving…');
  try{
    const {error}=await supabase.rpc('assign_tax_experts',{p_reviewer_id:reviewer,p_ticket_id:ticket.id,p_assignee_id:owner.id});
    if(error){showToast(error.message,true);return;}
    await loadSupabaseData();renderAssigneeOptions();renderAll();
    showToast(ticket.number+' reassigned.');
  }finally{setButtonLoading(button,false);syncAssignmentControls();}
}
async function submitReview(){
  const ticket=selectedTicket();
  if(!supabase||currentProfile?.staffRole!=='preparer'||!ticket||ticket.submitted)return;
  const button=el<HTMLButtonElement>('submitReview');
  setButtonLoading(button,true,'Submitting…');
  try{
    const {error}=await supabase.rpc('submit_for_review',{p_ticket_id:ticket.id});
    if(error){showToast(error.message,true);return;}
    await loadSupabaseData();renderAll();showToast(ticket.number+' submitted for review.');
  }finally{setButtonLoading(button,false);}
}

async function updateTicketWorkflow():Promise<void> {
  if(currentProfile?.role!=='admin'&&currentProfile?.staffRole!=='reviewer')return;
  if(!supabase){showToast('The secure workspace is unavailable.',true);return;}
  const ticket=selectedTicket();if(!ticket)return;
  const status=el<HTMLSelectElement>('statusSelect').value as TicketStatus;const priority=el<HTMLSelectElement>('prioritySelect').value;
  if(status===workflowStatusValue(ticket.status)&&priority===ticket.priority){showToast('No workflow changes to save.');return;}
  const ticketId=ticket.id;const ticketNumber=ticket.number;const button=el<HTMLButtonElement>('updateTicketButton');setButtonLoading(button,true,'Updating…');try{
    const {error}=await supabase.rpc('update_ticket_workflow',{p_ticket_id:ticketId,p_status:status,p_priority:priority});if(error){showToast(error.message,true);return;}
    const notified=await notifyTicketParticipants(ticketId);await loadSupabaseData();selectedTicketId=ticketId;renderAll();showToast(notified?`${ticketNumber} workflow updated.`:`Workflow updated, but the email notification could not be sent.`,!notified);
  }finally{setButtonLoading(button,false);}
}

async function addComment(event:SubmitEvent):Promise<void> {
  event.preventDefault();const ticket=selectedTicket();const input=el<HTMLTextAreaElement>('commentInput');const body=input.value.trim();if(!ticket||!currentProfile||!body)return;
  if(!supabase){showToast('The secure workspace is unavailable.',true);return;}
  const ticketId=ticket.id;const button=el<HTMLFormElement>('commentForm').querySelector<HTMLButtonElement>('button[type="submit"]')!;setButtonLoading(button,true,'Sending…');
  try{const {error}=await supabase.from('ticket_comments').insert({ticket_id:ticketId,author_id:currentProfile.id,body,is_system:false});if(error){showToast(error.message,true);return;}
    if(input.dataset.ticket===ticketId)input.value='';
    commentDrafts.delete(ticketId);
    const notified=await notifyTicketParticipants(ticketId);await loadSupabaseData();renderAll();showToast(notified?'Comment added.':'Comment added, but the email notification could not be sent.',!notified);
  }finally{setButtonLoading(button,false);}
}

function openNewTicketDialog(manual=false):void {
  const dialog=el<HTMLDialogElement>('newTicketDialog');
  el<HTMLElement>('newTicketKicker').textContent=manual?'Admin ticket':'New request';el<HTMLElement>('newTicketDialogTitle').textContent=manual?'Create a customer ticket':'Create a ticket';
  el<HTMLFormElement>('newTicketForm').dataset.manual=String(manual);dialog.showModal();
}
async function createTicket(event:SubmitEvent):Promise<void> {
  event.preventDefault();if(!currentProfile||!['client','admin'].includes(currentProfile.role)){showToast('You do not have permission to create tickets.',true);return;}
  if(!supabase){showToast('The secure workspace is unavailable.',true);return;}
  const manual=el<HTMLFormElement>('newTicketForm').dataset.manual==='true';if(manual&&currentProfile.role!=='admin'){showToast('Only the administrator can create a customer ticket.',true);return;}
  const button=el<HTMLFormElement>('newTicketForm').querySelector<HTMLButtonElement>('button[type="submit"]')!;setButtonLoading(button,true,'Creating…');
  const subject=el<HTMLInputElement>('newTicketTitle').value.trim();const country=el<HTMLSelectElement>('newTicketCountry').value;const year=Number(el<HTMLSelectElement>('newTicketYear').value);const description=buildRequestDescription(el<HTMLTextAreaElement>('newTicketDescription').value.trim());
  const customerEmail=(manual?el<HTMLInputElement>('manualTicketEmail').value:currentProfile.email).trim().toLowerCase();const customerName=(manual?el<HTMLInputElement>('manualTicketName').value:currentProfile.fullName).trim();
  if(!customerName||!customerEmail){showToast('Enter the customer name and email.',true);setButtonLoading(button,false);return;}
  try{
    const existingCustomer=manual?profilesDirectory.find((profile)=>profile.role==='client'&&profile.email.toLowerCase()===customerEmail):undefined;
    const {data,error}=await supabase.from('tickets').insert({requester_id:existingCustomer?.id??currentProfile.id,requester_email:customerEmail,requester_name:customerName,subject,country,tax_year:year,description,status:'new',priority:'Normal'}).select('id').single();
    if(error){showToast(error.message,true);return;}await loadSupabaseData();selectedTicketId=String(data.id);
    const notified=await notifyTicketParticipants(selectedTicketId);
    el<HTMLDialogElement>('newTicketDialog').close();el<HTMLFormElement>('newTicketForm').reset();renderAll();showToast(notified?(manual?'Customer ticket created and the administrator was notified.':'Request created and routed to the administrator.'):'Ticket created, but the email notification could not be sent.',!notified);
  }finally{setButtonLoading(button,false);}
}
async function inviteTeamMember(event:SubmitEvent):Promise<void> {
  event.preventDefault();if(currentProfile?.role!=='admin'){showToast('Only the administrator can add team members.',true);return;}
  if(!supabase){showToast('The secure workspace is unavailable.',true);return;}
  const button=el<HTMLFormElement>('teamInviteForm').querySelector<HTMLButtonElement>('button[type="submit"]')!;
  const payload={fullName:el<HTMLInputElement>('teamFullName').value.trim(),email:el<HTMLInputElement>('teamEmail').value.trim().toLowerCase(),phone:el<HTMLInputElement>('teamPhone').value.trim(),accessRole:el<HTMLSelectElement>('teamRole').value,jobTitle:el<HTMLSelectElement>('teamRole').selectedOptions[0].text,redirectTo:`${window.location.origin}/portal.html`};
  if(!/^[^\s@]+@simplicontax\.com$/.test(payload.email)){showToast('Use an @simplicontax.com email address.',true);return;}
  if(profilesDirectory.some((member)=>member.email.toLowerCase()===payload.email)){showToast('A team member already uses this email.',true);return;}
  setButtonLoading(button,true,'Sending…');try{
    const {data,error}=await supabase.functions.invoke('invite-team-member',{body:payload});if(error){showToast(error.message,true);return;}
    showToast(String((data as {message?:string})?.message??'Invitation sent.'));await loadSupabaseData();el<HTMLFormElement>('teamInviteForm').reset();el<HTMLDialogElement>('teamDialog').close();renderAssigneeOptions();renderUserDirectory();
  }finally{setButtonLoading(button,false);}
}

function openProfile(id=currentProfile?.id):void {
  if(currentProfile?.role!=='admin'||!currentProfile.active)return;
  const member=profilesDirectory.find(p=>p.id===id&&!p.removedAt);
  if(!member)return;
  const form=el<HTMLFormElement>('profileForm');
  form.dataset.member=member.id;
  form.dataset.originalEmail=member.email;
  el<HTMLElement>('profileRoleField').textContent=accessNames[member.staffRole??member.role];
  el<HTMLInputElement>('profileFullName').value=member.fullName;
  el<HTMLInputElement>('profilePhone').value=member.phone;
  el<HTMLInputElement>('profileJob').value=member.jobTitle;
  const email=el<HTMLInputElement>('profileEmail');
  email.value=member.email;
  email.readOnly=member.email.toLowerCase()==='info@simplicontax.com';
  const hint=el<HTMLElement>('profileEmailHint');
  const internal=member.role!=='client';
  email.oninput=()=>{
    const changed=email.value.trim().toLowerCase()!==member.email.toLowerCase();
    const invalid=internal&&!/^[^@\s]+@simplicontax\.com$/i.test(email.value.trim());
    email.setCustomValidity(invalid?'Use a @simplicontax.com work address.':'');
    hint.textContent=email.readOnly?'The primary administrator address is reserved.':
      invalid?'Use a @simplicontax.com work address.':changed?'Saving changes the address used to sign in and receive email.':
      internal?'Internal members use @simplicontax.com.':'Used for sign-in and client notifications.';
  };
  email.dispatchEvent(new Event('input'));
  el<HTMLElement>('profileError').textContent='';
  el<HTMLDialogElement>('profileDialog').showModal();
}

async function saveProfile(event:SubmitEvent):Promise<void> {
  event.preventDefault();
  const admin=currentProfile;
  if(!supabase||admin?.role!=='admin'||!admin.active)return;
  const form=el<HTMLFormElement>('profileForm');
  const dialog=el<HTMLDialogElement>('profileDialog');
  const {member:id,originalEmail}=form.dataset;
  const member=profilesDirectory.find(p=>p.id===id&&!p.removedAt);
  const button=form.querySelector<HTMLButtonElement>('button[type="submit"]')!;
  if(!member||!dialog.open||button.disabled)return;
  const error=el<HTMLElement>('profileError');
  const fullName=el<HTMLInputElement>('profileFullName').value.trim();
  const email=el<HTMLInputElement>('profileEmail').value.trim().toLowerCase();
  const phone=el<HTMLInputElement>('profilePhone').value.trim();
  const jobTitle=el<HTMLInputElement>('profileJob').value.trim();
  if(!fullName){error.textContent='Enter a full name.';return;}
  if(phone&&!/^[+0-9() .-]*[0-9][0-9() .-]*$/.test(phone)){error.textContent='Enter a valid phone number.';return;}
  error.textContent='';
  setButtonLoading(button,true,'Saving…');
  let saved=false;
  try{
    const {data:{session}}=await supabase.auth.getSession();
    if(!session||admin!==currentProfile)return;
    const response=await fetch('/api/update-profile',{
      method:'POST',headers:{'Content-Type':'application/json',Authorization:'Bearer '+session.access_token},
      body:JSON.stringify({id,originalEmail,fullName,email,phone,jobTitle}),
    });
    const result=await response.json();
    if(admin!==currentProfile)return;
    if(!response.ok||!result?.ok){
      error.textContent=result?.error||'Couldn’t save the profile. Please try again.';
      return;
    }
    saved=true;
    dialog.close();
    await loadSupabaseData();
    if(admin!==currentProfile)return;
    renderAssigneeOptions();renderUserDirectory();renderAll();
    showToast('Profile updated.');
  }catch{
    if(saved)showToast('Profile saved. Refresh Users to see the changes.',true);
    else error.textContent='Couldn’t confirm the update. Refresh Users and try again.';
  }finally{setButtonLoading(button,false);}
}

async function updatePassword(event:SubmitEvent):Promise<void> {
  event.preventDefault();if(!supabase)return;const password=el<HTMLInputElement>('resetPassword').value;const confirm=el<HTMLInputElement>('resetPasswordConfirm').value;if(password!==confirm){showToast('Passwords do not match.',true);return;}
  const button=el<HTMLFormElement>('resetPasswordForm').querySelector<HTMLButtonElement>('button[type="submit"]')!;setButtonLoading(button,true,'Updating…');try{const {error}=await supabase.auth.updateUser({password});if(error){showToast(error.message,true);return;}el<HTMLDialogElement>('resetPasswordDialog').close();showToast('Password updated successfully.');}finally{setButtonLoading(button,false);}
}

function wireEvents():void {
  el<HTMLDialogElement>('sessionOffline').oncancel=event=>event.preventDefault();
  document.querySelectorAll<HTMLButtonElement>('[data-dialog-close]').forEach((button)=>button.addEventListener('click',()=>button.closest<HTMLDialogElement>('dialog')?.close('cancel')));
  el<HTMLButtonElement>('clientDetailsButton').onclick=()=>{
    const ticket=selectedTicket();
    if(ticket&&supabase&&currentProfile&&currentProfile.staffRole!=='assistant')void showClientDetails(supabase,ticket.id,ticket.number);
  };
  el<HTMLButtonElement>('viewFilingBankDetails').addEventListener('click',()=>void viewFilingBankDetails());
  el<HTMLDialogElement>('filingBankDialog').addEventListener('close',()=>{
    for(const id of Object.keys(bankReviewFields))el<HTMLElement>(id).textContent='';
  });
  const authMenu=el<HTMLButtonElement>('authMenuToggle');const authNav=el<HTMLElement>('authSiteNav');
  authMenu.addEventListener('click',()=>{const open=authNav.classList.toggle('open');authMenu.setAttribute('aria-expanded',String(open));});authNav.querySelectorAll('a').forEach((link)=>link.addEventListener('click',()=>{authNav.classList.remove('open');authMenu.setAttribute('aria-expanded','false');}));
  document.querySelectorAll<HTMLButtonElement>('[data-auth-mode]').forEach((button)=>button.addEventListener('click',()=>{
    const mode=button.dataset.authMode as AuthMode;
    setAuthMode(mode);
    if(mode==='signup')el<HTMLButtonElement>('openOrganizer').click();
  }));el<HTMLFormElement>('authForm').addEventListener('submit',(event)=>void authenticate(event));
  document.querySelectorAll<HTMLButtonElement>('[data-auth-provider]').forEach((button)=>button.addEventListener('click',()=>void authenticateWithProvider(button.dataset.authProvider as Provider,button)));
  el<HTMLButtonElement>('forgotPassword').addEventListener('click',async()=>{
    if(!supabase){showToast('The secure workspace is unavailable.',true);return;}
    const emailInput=el<HTMLInputElement>('authEmail');
    if(!emailInput.reportValidity())return;
    const email=emailInput.value.trim().toLowerCase();
    const button=el<HTMLButtonElement>('forgotPassword');
    const usingCode=authMode==='code';
    setButtonLoading(button,true,'Sending link…');
    const redirectTo=`${window.location.origin}/portal.html`;
    try{
      const {error}=usingCode
        ?await supabase.auth.signInWithOtp({email,options:{shouldCreateUser:false,emailRedirectTo:redirectTo}})
        :await supabase.auth.resetPasswordForEmail(email,{redirectTo});
      showToast(error?error.message:usingCode?'Check your email for a sign-in link.':'Password reset email sent.',Boolean(error));
    }finally{setButtonLoading(button,false);}
  });
  const signOut=async(button:HTMLButtonElement)=>{setButtonLoading(button,true,'Signing out…');try{if(!supabase)throw new Error('The secure workspace is unavailable.');const userId=currentProfile?.id;const {error}=await supabase.auth.signOut(waitingUser||currentProfile?.role==='team'?{scope:'local'}:undefined);if(error)throw error;clearWorkspaceCache(userId);currentProfile=null;stopTicketReplySync();realtimeChannel?.unsubscribe();realtimeChannel=null;finishBootstrap(true);showToast('You have signed out securely.');}catch(error){showToast(error instanceof Error?error.message:'Unable to sign out.',true);}finally{setButtonLoading(button,false);}};
  ['signOutButton','sidebarSignOutButton','cancelLogin'].forEach((id)=>el<HTMLButtonElement>(id).addEventListener('click',()=>void signOut(el<HTMLButtonElement>(id))));
  const accountMenuButton=el<HTMLButtonElement>('accountMenuButton');const accountMenu=el<HTMLElement>('accountMenu');accountMenuButton.addEventListener('click',(event)=>{event.stopPropagation();const hidden=accountMenu.classList.toggle('hidden');accountMenuButton.setAttribute('aria-expanded',String(!hidden));});accountMenu.addEventListener('click',(event)=>event.stopPropagation());document.addEventListener('click',closeAccountMenu);document.addEventListener('keydown',(event)=>{if(event.key==='Escape')closeAccountMenu();});
  document.querySelectorAll<HTMLButtonElement>('[data-view]').forEach((button)=>button.addEventListener('click',()=>button.dataset.view==='tickets'?chooseQueue('all'):switchView(button.dataset.view as WorkspaceView)));
  document.querySelectorAll<HTMLButtonElement>('[data-user-tab]').forEach((button)=>button.addEventListener('click',()=>{activeUserDirectoryTab=button.dataset.userTab as 'clients'|'team';renderUserDirectory();}));
  document.querySelectorAll<HTMLButtonElement>('[data-filter],[data-queue]').forEach(button=>button.onclick=()=>chooseQueue(button.dataset.filter||button.dataset.queue||'all'));
  el<HTMLInputElement>('ticketSearch').oninput=renderTickets;
  el<HTMLInputElement>('peopleSearch').oninput=renderUserDirectory;
  document.addEventListener('keydown',event=>{
    if(event.key!=='/'||event.ctrlKey||event.metaKey||event.altKey||document.querySelector('dialog[open]')||!currentProfile||currentProfile.role==='client'||currentProfile.staffRole==='assistant'||(event.target as Element)?.closest('input,textarea,select,[contenteditable]'))return;
    event.preventDefault();
    for(const id of ['ticketSearch','documentSearch','peopleSearch'])if(el(id).getClientRects().length){el<HTMLInputElement>(id).focus();break;}
  });
  document.querySelectorAll<HTMLButtonElement>('[data-detail-tab]').forEach((button)=>button.addEventListener('click',()=>{setDetailTab(button.dataset.detailTab as 'activity'|'documents');markTicketRead();}));
  el<HTMLButtonElement>('browseButton').addEventListener('click',()=>fileInput.click());fileInput.addEventListener('change',()=>void handleFiles(fileInput.files??[]));const zone=el<HTMLElement>('uploadZone');['dragenter','dragover'].forEach((name)=>zone.addEventListener(name,(event)=>{event.preventDefault();zone.classList.add('dragging');}));['dragleave','drop'].forEach((name)=>zone.addEventListener(name,(event)=>{event.preventDefault();zone.classList.remove('dragging');}));zone.addEventListener('drop',(event)=>void handleFiles((event as DragEvent).dataTransfer?.files??[]));
  el<HTMLButtonElement>('submitReview').onclick=()=>void submitReview();
  el<HTMLSelectElement>('assigneeSelect').onchange=syncAssignmentControls;
  el<HTMLSelectElement>('reviewerSelect').onchange=syncAssignmentControls;
  const refreshWork=el<HTMLButtonElement>('refreshWork');
  refreshWork.onclick=async()=>{
    if(refreshWork.disabled)return;
    refreshWork.disabled=true;
    refreshWork.setAttribute('aria-busy','true');
    try{
      // Show one full turn even when the local response is nearly instant.
      await Promise.all([refreshTicketData(true),new Promise(resolve=>window.setTimeout(resolve,700))]);
    }finally{
      refreshWork.removeAttribute('aria-busy');
      refreshWork.disabled=false;
    }
  };
  el<HTMLButtonElement>('assignButton').addEventListener('click',()=>void assignTicket());el<HTMLButtonElement>('updateTicketButton').addEventListener('click',()=>void updateTicketWorkflow());el<HTMLFormElement>('commentForm').addEventListener('submit',(event)=>void addComment(event));
  el<HTMLButtonElement>('newTicketButton').addEventListener('click',()=>openNewTicketDialog());el<HTMLButtonElement>('newManualTicketButton').addEventListener('click',()=>openNewTicketDialog(true));el<HTMLFormElement>('newTicketForm').addEventListener('submit',(event)=>void createTicket(event));
  const teamDialog=el<HTMLDialogElement>('teamDialog');el<HTMLButtonElement>('inviteTeamButton').addEventListener('click',()=>teamDialog.showModal());el<HTMLFormElement>('teamInviteForm').addEventListener('submit',(event)=>void inviteTeamMember(event));
  const userActionDialog=el<HTMLDialogElement>('userActionDialog');el<HTMLButtonElement>('cancelUserAction').addEventListener('click',()=>{pendingUserAction=null;userActionDialog.close();});el<HTMLButtonElement>('confirmUserAction').addEventListener('click',()=>void manageTeamMember());
  const documentDeleteDialog=el<HTMLDialogElement>('documentDeleteDialog');el<HTMLButtonElement>('cancelDocumentDelete').addEventListener('click',()=>{pendingDeleteDocumentId='';documentDeleteDialog.close();});el<HTMLButtonElement>('confirmDocumentDelete').addEventListener('click',()=>void deleteDocument());
  ['profileButton','accountProfileButton'].forEach((id)=>el<HTMLButtonElement>(id).addEventListener('click',()=>{closeAccountMenu();openProfile();}));el<HTMLButtonElement>('accountSecurityButton').addEventListener('click',()=>{closeAccountMenu();el<HTMLDialogElement>('resetPasswordDialog').showModal();});el<HTMLFormElement>('profileForm').addEventListener('submit',(event)=>void saveProfile(event));
  wireNotifications();
  el<HTMLInputElement>('documentSearch').addEventListener('input',renderGlobalDocuments)
  wireIntake();
  el<HTMLFormElement>('resetPasswordForm').addEventListener('submit',(event)=>void updatePassword(event));el<HTMLButtonElement>('mobileMenu').addEventListener('click',()=>el<HTMLElement>('portalSidebar').classList.toggle('open'));
  el<HTMLButtonElement>('replySyncNow').addEventListener('click',()=>void syncTicketEmailReplies(true));
}

async function initialize():Promise<void> {
  if (import.meta.env.DEV && ['localhost','127.0.0.1','[::1]'].includes(location.hostname)
    && new URLSearchParams(location.search).get('preview') === 'questionnaire') {
    finishBootstrap();
    el<HTMLElement>('authShell').classList.add('hidden');
    document.title = 'Tax Questionnaire Preview | Simplicon Tax';
    const preview = wireTaxQuestionnaire(null, {
      showWorkspace: () => location.assign('/portal.html'),
      notifyTeam: async () => {},
      openTicket: async () => {},
    });
    await preview.open('preview');
    return;
  }
  if(supabase){
    taxQuestionnaire=wireTaxQuestionnaire(supabase,{
      showWorkspace,
      notifyTeam:notifyTicketParticipants,
      openTicket:async ticketId=>{
        await loadSupabaseData();
        if(!tickets.some(ticket=>ticket.id===ticketId))throw new Error('We couldn’t open the request. Please try again.');
        selectedTicketId=ticketId;
        showWorkspace();
        setDetailTab('documents');
      },
    });
    el<HTMLButtonElement>('resumeFilingQuestionnaire').addEventListener('click',()=>{
      if(currentProfile?.role==='client')void taxQuestionnaire?.open(currentProfile.id);
    });
  }
  wireOrganizer((email)=>{
    setAuthMode('code');
    history.replaceState(null,'','?mode=code');
    el<HTMLInputElement>('authEmail').value=email;
    el<HTMLElement>('organizerSignInStatus').textContent='If this is a new account, check your email for your one-time login code. Existing clients can use Sign in.';
    el<HTMLInputElement>('authPassword').focus();
  });
  const internalEmail=el<HTMLInputElement>('teamEmail');
  internalEmail.addEventListener('input',()=>{
    internalEmail.setCustomValidity(internalEmail.value&&!/^[^\s@]+@simplicontax\.com$/i.test(internalEmail.value.trim())?'Use an @simplicontax.com work email.':'');
  });
  internalEmail.form?.addEventListener('reset',()=>internalEmail.setCustomValidity(''));
  const recheckDevice=()=>{
    if(currentProfile?.role==='team'&&mobileDevice())void denyDevice(currentProfile.id);
  };
  window.addEventListener('pageshow',recheckDevice);
  window.addEventListener('online',()=>{if(currentProfile?.role==='team')void verifyCurrentAccess();});
  window.addEventListener('offline',()=>{
    const lock=el<HTMLDialogElement>('sessionOffline');
    if(currentProfile?.role==='team'&&!lock.open)lock.showModal();
  });
  window.setInterval(()=>{if(currentProfile?.role==='team')void verifyCurrentAccess();},10000);
  document.addEventListener('visibilitychange',()=>{
    if(document.hidden)return;
    if(currentProfile?.role==='team')void verifyCurrentAccess();
    if(currentProfile?.role==='admin')void loginAdmin?.refresh();
    if(waitingUser)void enterAuthenticatedWorkspace(waitingUser);
  });
  window.addEventListener('focus',recheckDevice);
  window.addEventListener('resize',recheckDevice);
  wireEvents();startTicketReplySync();updateLocalGreeting();window.setInterval(updateLocalGreeting,60000);window.setInterval(()=>void verifyCurrentAccess(),60000);window.addEventListener('focus',()=>{void verifyCurrentAccess();void syncTicketEmailReplies(false);if(currentProfile&&!document.querySelector('dialog[open]'))void refreshTicketData();});window.addEventListener('pageshow',()=>startTicketReplySync());document.addEventListener('visibilitychange',()=>{if(document.visibilityState==='visible')void syncTicketEmailReplies(false);});
  window.setInterval(async()=>{
    if(!supabase||!currentProfile||currentProfile.role==='client'||document.hidden)return;
    if(currentProfile.staffRole==='assistant'){void calls?.check();return;}
    const {data,error}=await supabase.from('portal_tickets').select('id,assigned_to,reviewer_id,submitted_for_review_at');
    if(!error&&data&&(data.length!==tickets.length||data.some(r=>!tickets.some(t=>t.id===r.id&&t.assigneeId===r.assigned_to&&t.reviewerId===(r.reviewer_id||'')&&!!t.submitted===!!r.submitted_for_review_at))))await refreshTicketData();
  },15000);
  const requestedMode=new URLSearchParams(window.location.search).get('mode');
  setAuthMode(requestedMode==='signup'||requestedMode==='code'?requestedMode:'signin');
  const showGuest=()=>{
    finishBootstrap(true);
    if(authMode==='signup')el<HTMLButtonElement>('openOrganizer').click();
  };
  if(!isSupabaseConfigured){el<HTMLElement>('authConfig').classList.remove('hidden');showGuest();return;}
  try{const {data,error}=await supabase!.auth.getSession();if(error)throw error;if(data.session?.user){await enterAuthenticatedWorkspace(data.session.user);}else showGuest();}catch(error){finishBootstrap(true);showToast(error instanceof Error?error.message:'Unable to restore your session.',true);}
  supabase!.auth.onAuthStateChange((event,session)=>{
    if(event==='PASSWORD_RECOVERY'&&session?.user){
      recoveryUser=session.user.id;
      window.setTimeout(()=>void enterAuthenticatedWorkspace(session.user),0);
      return;
    }
    if(event==='SIGNED_IN'&&session?.user&&!currentProfile){window.setTimeout(()=>void enterAuthenticatedWorkspace(session.user),0);}
    if(event==='SIGNED_OUT'){signInGeneration++;recoveryUser=undefined;clearWorkspaceCache(currentProfile?.id);currentProfile=null;stopTicketReplySync();realtimeChannel?.unsubscribe();realtimeChannel=null;finishBootstrap(true);}
  });
}

if(document.readyState==='loading')document.addEventListener('DOMContentLoaded',()=>{void initialize();},{once:true});
else void initialize();
