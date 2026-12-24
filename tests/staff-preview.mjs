import {previewLeads} from './preview-leads.mjs';
// Loopback-only demo. No credentials or live storage.
import { createServer } from 'vite';
import { samples } from './document-pages.mjs';
import { renderPage,previewHeaders } from '../server/document-pages.ts';
const port=Number(process.env.STAFF_PREVIEW_PORT||4199);
const origin='http://127.0.0.1:'+port;
process.env.VITE_SUPABASE_URL=origin;
process.env.VITE_SUPABASE_PUBLISHABLE_KEY='local-demo';
const profiles=['admin','preparer','reviewer','assistant','client'].map((access,i)=>({
  id:'00000000-0000-4000-8000-00000000000'+i,access,active:true,removed_at:null,
  role:i===0||i===4?access:'team',staff_role:i===0||i===4?null:access,
  full_name:['Alex Admin','Priya Kumar','Jane Reed','Sam Lee','Casey Client'][i],email:access+(access==='client'?'@example.test':'@simplicontax.com'),phone:i===4?'+1 202 555 0110':null
}));
profiles.push({...profiles[1],id:crypto.randomUUID(),access:'preparer2',full_name:'Owen Li',email:'owen@simplicontax.com'},
 {...profiles[2],id:crypto.randomUUID(),access:'reviewer2',full_name:'Lena Chen',email:'lena@simplicontax.com'},
 {...profiles[0],id:crypto.randomUUID(),access:'admin2',full_name:'Tara Roy',email:'tara@simplicontax.com'});
profiles.push({...profiles[3],id:crypto.randomUUID(),access:'assistant2',full_name:'Mia Chen',email:'mia@simplicontax.com'});
const leadHandler=previewLeads(profiles,()=>tickets);
const encode=o=>Buffer.from(JSON.stringify(o)).toString('base64url');
const tokens=new Map();
const signIns=new Map();
const runId=crypto.randomUUID();
const mobileSessions=new Set();
const organizerKeys='employment capital_gains property rental self_employment interest_dividends retirement digital_assets foreign_activity dependents unemployment state_refund disability_benefits gambling cancelled_debt estimated_payments'.split(' ');
const organizerAnswers=Object.fromEntries(organizerKeys.filter(key=>!['employment','state_refund'].includes(key)).map(key=>[key,['interest_dividends','capital_gains'].includes(key)]));
const drafts=['Jordan Taylor','Mira Singh','Dylan Stone','Jamie Green','Avery Park'].map((full_name,i)=>({
  client_id:crypto.randomUUID(),full_name,opened:new Set(),owner:profiles.find(p=>p.access===(i%2?'assistant2':'assistant')),
  saved:i===0?{...organizerAnswers,employment:true}:i===2?Object.fromEntries(organizerKeys.map(k=>[k,false])):Object.fromEntries(Object.entries(organizerAnswers).slice(i*3))
}));
const ticket={id:'b87f8a09-40af-47fb-b00f-f7de73f63b5c',ticket_number:'ST-002000',requester_id:profiles[4].id,requester_name:'Casey Client',subject:'U.S. tax filing questionnaire',description:'2025 return',country:'United States',tax_year:2025,status:'open',priority:'Normal',updated_at:new Date().toISOString(),assigned_to:profiles[1].id,reviewer_id:profiles[2].id};
const tickets=[ticket,...['pending_for_review','waiting_for_client','work_in_progress','completed'].map((status,i)=>({...ticket,id:ticket.id.slice(0,-1)+i,ticket_number:'ST-00199'+(9-i),subject:['Investment income review','Missing W-2 form','Rental property expenses','Federal return'][i],description:['Review brokerage statements','Awaiting the second W-2','Confirm deductible expenses','Filing complete'][i],requester_name:['Maya Patel','Jordan Lee','Avery Wilson','Sam Rivera'][i],priority:['High','Normal','Urgent','Low'][i],status,updated_at:new Date(Date.now()-3600000*(i+1)).toISOString()}))];
tickets[2].assigned_to=profiles[5].id;
tickets[3].reviewer_id=profiles[6].id;
tickets[4].assigned_to=profiles[5].id;
tickets[4].reviewer_id=profiles[6].id;
tickets[1].submitted_for_review_at=new Date().toISOString();
tickets.push({...ticket,id:crypto.randomUUID(),ticket_number:'ST-002001',subject:ticket.subject,requester_name:'Ari Gray',assigned_to:profiles[0].id,reviewer_id:null,status:'new'});
const comments=tickets.map((t,i)=>({id:'sample'+i,ticket_id:t.id,author_id:ticket.requester_id,created_at:t.updated_at,body:i?t.description:'I uploaded my W-2 and bank statement. Can you confirm you have everything?',via_email:i===0,notification_reads:[]}));
const receipts=new Set();
const docs=[...await samples()].map(([file_name,data],i)=>({id:'10000000-0000-4000-8000-00000000000'+i,file_name,data,ticket_id:ticket.id,uploaded_by:profiles[4].id,created_at:ticket.updated_at,storage_path:ticket.id+'/'+file_name,size_bytes:data.length}));
const server=await createServer({cacheDir:'node_modules/.vite-assignments',server:{host:'127.0.0.1',port,strictPort:true},plugins:[{
 name:'local-staff-demo',
 transform(code,id){
   if(id.endsWith('/src/supabase.ts'))return code.replace('persistSession: true', 'storage: sessionStorage, storageKey: "demo-"+location.search, persistSession: true');
 },
 transformIndexHtml(html,ctx){
   const url=new URL(ctx.originalUrl||ctx.path,origin);
   if(url.pathname==='/contact.html'||url.pathname==='/contact') {
     return html.replace('id="contactForm"', 'id="contactForm" data-demo="true"')
       .replace('Start the conversation', 'Local preview · No email will be sent')
       .replace('Thank you — your enquiry has been sent.', 'Preview complete')
       .replace(/<p>Our team will review your message.*?<\/p>/, '<p>No enquiry was saved or sent.</p>');
   }
   if(url.pathname!=='/portal.html'||!url.searchParams.has('role'))return html;
   const profile=profiles.find(p=>p.access===url.searchParams.get('role'))||profiles[1];
   const exp=Math.floor(Date.now()/1000)+86400;
   const token=encode({alg:'HS256',typ:'JWT'})+'.'+encode({sub:profile.id,exp,session_id:crypto.randomUUID(),role:'authenticated'})+'.preview';
   tokens.set(token,profile);
   if(profile.role==='team'&&url.searchParams.get('demo')==='approved')signIns.set(token,{request_id:crypto.randomUUID(),state:'approved',full_name:profile.full_name,email:profile.email,staff_role:profile.staff_role,requested_at:new Date().toISOString(),last_seen:new Date().toISOString(),pc_name:'Demo desktop',ip:'127.0.0.1',user_agent:'Desktop preview'});
   if(url.searchParams.get('device')==='mobile')mobileSessions.add(token);
   const user={id:profile.id,email:profile.email,role:'authenticated',aud:'authenticated',app_metadata:{},user_metadata:{full_name:profile.full_name}};
   const session={access_token:token,user,refresh_token:'preview',expires_at:exp,expires_in:86400,token_type:'bearer'};
   if((profile.role==='admin'||profile.staff_role==='reviewer')){
     html=html.replace('<div class="activity-list"','<button type="button" style="align-self:flex-start;border:1px solid #cadce4;color:#275067;background:#f4f8fa;padding:6px 10px;border-radius:7px;cursor:pointer" id="simulateReply">Simulate client email reply</button><div class="activity-list"');
     html=html.replace('</body>','<script>document.getElementById("simulateReply").onclick=async()=>{const number=document.getElementById("detailId").textContent;const result=await fetch("/api/demo-reply",{method:"POST",headers:{Authorization:"Bearer '+token+'"},body:JSON.stringify({number})});const id=await result.json();location.search="?role='+profile.access+'&ticket="+id}</script></body>');
   }
   return html.replace('<head>','<head><style>#portalApp .desk-heading:after{content:"Local preview";color:#765615;font-size:11px;background:#fff5db;padding:4px 7px;border-radius:6px;margin-left:6px}</style><script>{const k="demo-"+location.search;if(!sessionStorage.getItem(k)||sessionStorage.getItem(k+"-run")!=="'+runId+'"){sessionStorage.setItem(k,'+JSON.stringify(JSON.stringify(session))+');sessionStorage.setItem(k+"-run","'+runId+'")}}</script>');
 },
 configureServer(vite){
  vite.middlewares.use(async(req,res,next)=>{
   const url=new URL(req.url,origin),path=url.pathname;
   if(!/^\/(rest|api|functions|auth|storage)\//.test(path))return next();
   const self=tokens.get(req.headers.authorization?.slice(7));
   const json=(obj,status=200)=>{res.writeHead(status,{'Content-Type':'application/json','Cache-Control':'no-store'});res.end(JSON.stringify(obj));};
   if(!self)return json({},401);
   const posted=async()=>{let raw='';for await(const chunk of req)raw+=chunk;return JSON.parse(raw||"{}");};
   if(path==='/auth/v1/logout'){
     signIns.delete(req.headers.authorization.slice(7));
     mobileSessions.delete(req.headers.authorization.slice(7));
     tokens.delete(req.headers.authorization.slice(7));
     return json({});
   }
   const mobile=mobileSessions.has(req.headers.authorization.slice(7))||req.headers['sec-ch-ua-mobile']==='?1'||/android|iphone|ipad|ipod|mobile|tablet|windows phone|silk\/|kindle|webos/i.test(req.headers['user-agent']||'');
   const token=req.headers.authorization.slice(7);
   const access=()=>self.role!=='team'?self.role:mobile?'desktop_required':
     ({approved:'team',revoked:'revoked',rejected:'rejected'})[signIns.get(token)?.state]||'approval_required';
   if(path==='/rest/v1/rpc/workspace_access'){
     const device=await posted();
     return json(self.role==='team'&&device.mobile?'desktop_required':access());
   }
   if(path==='/rest/v1/rpc/staff_check_in'){
     const now=new Date().toISOString();
     if(access()==='approval_required'&&!signIns.has(token))signIns.set(token,{
       request_id:crypto.randomUUID(),state:'pending',full_name:self.full_name,email:self.email,
       staff_role:self.staff_role,pc_name:null,requested_at:now,ip:req.socket.remoteAddress,user_agent:req.headers['user-agent']
     });
     const entry=signIns.get(token);
     if(entry)entry.last_seen=now;
     return json({access:access(),reference:entry?.request_id.slice(0,8).toUpperCase()});
   }
   if(self.role==='team'&&access()!=='team')return json({},403);
   if(path==='/rest/v1/rpc/admin_staff_logins'){
     if(self.role!=='admin')return json({},403);
     return json([...signIns.values()].filter(r=>['pending','approved'].includes(r.state)).reverse());
   }
   if(path==='/rest/v1/rpc/manage_staff_login'){
     if(self.role!=='admin')return json({},403);
     const {action,request,pc_label}=await posted();
     if(action==='revoke_all'){
       const active=[...signIns.values()].filter(r=>r.state==='approved');
       for(const entry of active)entry.state='revoked';
       return json(active.length);
     }
     const entry=[...signIns.values()].find(r=>r.request_id===request);
     if(!entry||!['approve','reject','revoke'].includes(action)||entry.state!==(action==='revoke'?'approved':'pending'))return json({},409);
     entry.state={approve:'approved',reject:'rejected',revoke:'revoked'}[action];
     entry.pc_name=pc_label;
     return json(1);
   }
   const visible=tickets.filter(t=>self.role==='client'?self.id===t.requester_id:self.staff_role==='reviewer'?t.reviewer_id===self.id:t.assigned_to===self.id);
   const has=id=>visible.some(t=>t.id===id);
   const rpc=path.split('/').pop();
   if(['admin_work_reports','archive_unanswered_lead','list_leads','distribute_leads','log_lead_call','assign_leads','import_leads','lead_assistants'].includes(rpc))return leadHandler(rpc,self,posted,url,json);
   if(rpc==='ticket_client_details'){
     const {p_ticket}=await posted();
     const t=visible.find(t=>t.id===p_ticket);
     if(!t||self.staff_role==='assistant')return json(null);
     return json({name:t.requester_name,year:t.tax_year,country:t.country,submitted:t.updated_at,birth:'1991-09-16',visa:'H1B',occupation:'Employed',marital:'Single',taxType:'SSN',answers:{...organizerAnswers,employment:true,state_refund:false}});
   }
   if(path==='/rest/v1/portal_profiles'||path==='/rest/v1/profiles')return json(req.headers.accept?.includes('vnd.pgrst.object')?self:profiles.map(p=>self.role==='admin'||p===self?p:{...p,email:'',phone:null,job_title:null}));
   if(/^\/rest\/v1\/rpc\/(organizer_queue|organizer_assignment_count|organizer_calls|open_organizer_for_call|release_organizer_call|save_organizer_answers)$/.test(path)){
     if(self.staff_role!=='assistant'||!self.active||self.removed_at)return json({message:'Access denied'},403);
     if(rpc==='organizer_assignment_count')return json(drafts.filter(d=>d.owner.id===self.id).length);
     if(rpc==='organizer_queue')return json(drafts.map(d=>{
       const missing=organizerKeys.filter(k=>!(k in d.saved));
       return {client_id:d.client_id,full_name:d.full_name,missing,owner_name:d.owner.full_name,assigned_to_me:d.owner.id===self.id,
         current_level:organizerKeys.slice(0,10).some(k=>missing.includes(k))?1:missing.length?2:3};
     }).sort((a,b)=>Number(b.assigned_to_me)-Number(a.assigned_to_me)));
     if(rpc==='organizer_calls')return json(drafts.map(d=>({client_id:d.client_id,full_name:d.full_name,missing:organizerKeys.filter(k=>!(k in d.saved)),mine:d.opened.has(self.id)})));
     const {client,answers,original}=await posted();
     const draft=drafts.find(d=>d.client_id===client);
     if(!draft)return json({message:'Organizer unavailable'},404);
     const organizerAnswers=draft.saved;
     if(rpc==='open_organizer_for_call'){draft.opened.add(self.id);return json(organizerAnswers);}
     if(!draft.opened.has(self.id))return json({message:'Access denied'},403);
     if(rpc==='release_organizer_call'){draft.opened.delete(self.id);return json(null);}
     if(!answers||!original||!Object.keys(answers).length||Object.entries(answers).some(([k,v])=>!organizerKeys.includes(k)||typeof v!=='boolean'||organizerAnswers[k]!==original[k]))
       return json({message:'An answer changed. Refresh the organizer.'},409);
     Object.assign(organizerAnswers,answers);
     return json(null);
   }
   if(self.access==='assistant')return json([],403);
   if(path==='/rest/v1/portal_tickets')return json(visible);
   if(path==='/api/update-profile'){
     if(req.method!=='POST'||self.role!=='admin'||!self.active)return json({error:'Administrator access required.'},403);
     const {id,originalEmail,email,fullName,phone,jobTitle}=await posted();
     const member=profiles.find(p=>p.id===id&&!p.removed_at);
     if(!member||member.email!==originalEmail)return json({error:'Refresh Users and try again.'},409);
     if(!fullName?.trim()||!email||(member.role!=='client'&&!/^[^@\s]+@simplicontax\.com$/i.test(email)))return json({error:'Check the name and email address.'},400);
     if(profiles.some(p=>p!==member&&p.email===email)||email==='info@simplicontax.com')return json({error:'This address is unavailable.'},409);
     if(member.role==='client')for(const t of tickets.filter(t=>t.requester_id===id&&t.requester_name===member.full_name))t.requester_name=fullName;
     Object.assign(member,{email,full_name:fullName,phone,job_title:jobTitle});
     return json({ok:true});
   }
   if(path==='/rest/v1/rpc/set_staff_role'){
     const {member,access_role}=await posted();
     const user=profiles.find(p=>p.id===member&&p.active&&!p.removed_at&&p.role!=='client');
     if(self.role!=='admin'||!user||user===self||!['admin','preparer','reviewer','assistant'].includes(access_role))return json({message:'Role change denied.'},403);
     if((user.staff_role||user.role)!==access_role){
       user.role=access_role==='admin'?'admin':'team';
       user.staff_role=access_role==='admin'?null:access_role;
       for(const t of tickets.filter(t=>t.assigned_to===member||t.reviewer_id===member))Object.assign(t,{assigned_to:self.id,reviewer_id:null,submitted_for_review_at:null});
     }
     return json(null);
   }
   if(path==='/rest/v1/notification_reads'){
     for(const row of [await posted()].flat())receipts.add(self.id+row.activity_id);
     return json([]);
   }
   if(path==='/rest/v1/ticket_comments'&&req.method==='POST'){
     const {ticket_id,body}=await posted();
     if(!has(ticket_id))return json({},403);
     comments.unshift({ticket_id,body,id:crypto.randomUUID(),created_at:new Date().toISOString(),author_id:self.id,review_only:self.staff_role==='preparer'});
     return json([]);
   }
   if(path==='/api/demo-reply'&&(self.role==='admin'||self.staff_role==='reviewer')){
     const {number}=await posted();
     const target=visible.find(t=>t.ticket_number===number);
     if(!target)return json(null,404);
     comments.unshift({ticket_id:target.id,body:'Thanks for the update. I will check the documents today.',id:crypto.randomUUID(),created_at:new Date().toISOString(),author_id:target.requester_id,via_email:true});
     return json(target.id);
   }
   if(path.startsWith('/rest/v1/rpc/')){
     const values=await posted();
     const target=visible.find(t=>t.id===values.p_ticket_id);
     if(!target)return json(null,404);
     if(path.endsWith('/submit_for_review')&&self.staff_role==='preparer'&&target.reviewer_id){
       if(!target.submitted_for_review_at)comments.unshift({ticket_id:target.id,body:'Submitted for review.',id:crypto.randomUUID(),author_id:self.id,is_system:true,review_only:true,created_at:new Date().toISOString()});
       target.submitted_for_review_at=new Date().toISOString();
     }else if(self.role==='admin'||self.staff_role==='reviewer'){
       if(path.endsWith('/assign_tax_experts')){
         const owner=profiles.find(p=>p.id===values.p_assignee_id);
         const reviewer=profiles.find(p=>p.id===values.p_reviewer_id);
         if(!(owner?.role==='admin'&&!values.p_reviewer_id||owner?.staff_role==='preparer'&&reviewer?.staff_role==='reviewer'))return json({},400);
         if(target.assigned_to!==owner.id)target.submitted_for_review_at=null;
         target.assigned_to=owner.id;
         target.reviewer_id=reviewer?.id??null;
         if(target.status==='new')target.status='open';
       }else if(path.endsWith('/update_ticket_workflow')){
         target.status=values.p_status;target.priority=values.p_priority;target.submitted_for_review_at=null;
       }else return json(null,403);
     }else return json(null,403);
     return json(null);
   }
   if(path==='/api/sync-ticket-replies')return json({mailbox:'INBOX',imported:0});
   if(path==='/api/ticket-notification')return json({preview:true,sent:0});
   if(path==='/rest/v1/portal_comments')return json(comments.filter(c=>has(c.ticket_id)&&(!c.review_only||self.staff_role==='reviewer'||self.id===c.author_id)).map(c=>({...c,notification_reads:receipts.has(self.id+c.id)?[{activity_id:c.id}]:[]})));

   if(path==='/rest/v1/portal_documents')return json(docs.filter(d=>has(d.ticket_id)).map(({data,...meta})=>({...meta,storage_path:self.role==='team'?null:meta.storage_path})));

   if(path==='/api/document-preview'){
     const doc=docs.find(d=>d.id===url.searchParams.get('id'));
     if(!doc||!has(doc.ticket_id)||self.role!=='team')return json({},403);
     try{
       const result=await renderPage(doc.data,doc.file_name,Number(url.searchParams.get('page')));
       res.writeHead(200,{...previewHeaders(result),'Cache-Control':'no-store'});
       return res.end(result.bytes);
     }catch{return json({},422);}
   }
   if(path==='/api/tax-filing-bank'&&req.method==='GET'){
     const target=visible.find(t=>t.id===url.searchParams.get('ticket'));
     if(!target||!self.active||self.removed_at||!((self.role==='admin'&&target.assigned_to===self.id)
       ||(self.role==='team'&&self.staff_role==='reviewer'&&target.reviewer_id===self.id)))return json({error:'Bank details access denied.'},403);
     return json({bankName:'Sample Bank',accountType:'checking',routingNumber:'000000000',accountNumber:'DEMO'});
   }
   return json([]);
  });
 }
}]});
await server.listen();
console.log(origin+'/portal.html?role=preparer');
