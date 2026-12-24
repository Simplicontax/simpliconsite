import { allocateLeads } from './lead-allocation';
import type { SupabaseClient } from '@supabase/supabase-js';
import { questions } from './tax-questionnaire';

type Agent={id:string;name:string};
type Call={response:string|null;outcome:string|null;follow_up:string|null};
type Entry=Call & {author:string;created_at:string;other:string;comment:string};
type Lead=Call & {id:string;full_name:string;phone:string;email:string;source:string;notes:string;assistant_id:string;owner_name:string;created_at:string;updated_at:string;revision:number;history:Entry[]|null};
const responses=['Line Busy','Switched Off','Voice Mail','Call Answered','Wrong Number'];
const outcomes=['Follow up','Questionnaire filled','Not interested','Other'];
const tabs=['All leads','Fresh leads','Follow up','Not interested','Positive leads','Archived'];
const missed=['Line Busy','Voice Mail','Switched Off'];
const archiveReasons=['Wrong Number','Not interested','Unanswered'];
const archived=(l:Call)=>l.response==='Wrong Number'||l.outcome==='Not interested'||l.outcome==='Unanswered';
function priorAttempts(l:Lead){
  let n=0;
  for(const entry of l.history??[]){
    if(archived(entry)||entry.outcome==='Questionnaire filled')break;
    if(entry.response!=='Reassigned'&&entry.follow_up)n++;
  }
  return n;
}
const esc=(s:unknown)=>String(s??'').replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;').replace(/"/g,'&quot;').replace(/'/g,'&#39;');
const initials=(name:string)=>esc(name.trim().split(/\s+/).slice(0,2).map(n=>n[0]).join('').toUpperCase());
const date=(s:string|null)=>s?new Date(s).toLocaleString('en-US',{month:'short',day:'numeric',year:'numeric',hour:'numeric',minute:'2-digit'}):'—';
const options=(items:string[],current='')=>items.map(i=>`<option ${current===i?'selected':''}>${esc(i)}</option>`).join('');
const isFinal=(outcome:string|null)=>outcome==='Not interested'||outcome==='Questionnaire filled';
const bucket=(c:Call)=>archived(c)?5:c.outcome==='Questionnaire filled'?4:c.follow_up||c.response?2:1;
const inBucket=(c:Call,index:number)=>index===0||bucket(c)===index||(index===3&&c.outcome==='Not interested');
const status=(c:Call)=>c.outcome||c.response||'New';
function timing(s:string|null){
  if(!s)return '';
  const now=new Date(),due=new Date(s);
  return due<now?'Overdue':due.toDateString()===now.toDateString()?'Due today':'Upcoming';
}
const tag=(l:Call)=>`<span class="ld-status" data-state="${esc(status(l))}">${esc(status(l))}</span>`;
const icon=(path:string)=>`<svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="${path}"/></svg>`;
const refreshIcon=icon('M20 6v5h-5M4 18v-5h5M20 11a8 8 0 0 0-15-3M4 13a8 8 0 0 0 15 3');
const calendarIcon=icon('M5 5h14a2 2 0 0 1 2 2v12a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V7a2 2 0 0 1 2-2M7 3v4m10-4v4M3 10h18M9 15h6m-3-3v6');
const pair=(k:string,v:string)=>`<div><dt>${esc(k)}</dt><dd>${esc(v||'—')}</dd></div>`;
export async function showClientDetails(client:SupabaseClient,id:string,number:string){
  const dialog=document.getElementById('clientDetailsDialog') as HTMLDialogElement;
  const body=document.getElementById('clientDetailsContent')!;
  dialog.scrollTop=0;
  dialog.dataset.ticket=id;
  dialog.onclose=()=>{body.replaceChildren();delete dialog.dataset.ticket;};
  body.textContent='Loading client details…';
  dialog.showModal();
  const {data:d,error}=await client.rpc('ticket_client_details',{p_ticket:id});
  if(!dialog.open||dialog.dataset.ticket!==id)return;
  if(error||!d){body.textContent='Details are unavailable. Refresh the ticket and try again.';return;}
  body.innerHTML=`<div class="ld-person"><span class="ld-avatar">${initials(d.name||'')}</span><div><h3>${esc(d.name||'Client')}</h3><small>${esc(number)} · ${esc(d.year)} · ${esc(d.country)}</small></div></div>`+
    (d.submitted?`<dl class="ld-pairs">${pair('Date of birth',d.birth)}${pair('Visa status',d.visa)}${pair('Occupation',d.occupation)}${pair('Marital status',d.marital)}${pair('Tax ID type',d.taxType)}${pair('Submitted',date(d.submitted))}</dl>
    <h3>Questionnaire answers</h3>${Object.entries({...questions[1],...questions[2]}).map(([k,q])=>`<div class="ld-answer"><span>${esc(q)}</span><b>${d.answers?.[k]===true?'Yes':d.answers?.[k]===false?'No':'—'}</b></div>`).join('')}`:'<p>No submitted questionnaire is linked to this ticket.</p>');
}

export function createLeadDesk(client:SupabaseClient,admin:boolean,toast:(message:string,error?:boolean)=>void){
  const root=document.getElementById('leadsView')!;
  const find=<T extends HTMLElement=HTMLButtonElement>(selector:string)=>root.querySelector<T>(selector)!;
  const buttons=(selector:string)=>root.querySelectorAll<HTMLButtonElement>(selector);
  let all:Lead[]=[],staff:Agent[]=[],tab=admin?0:1,page=0,search='',filter='',owner='',generation=0;
  let dirty=false,timer:number|undefined;
  const selected=new Set<string>();
  const staffOptions=(value='')=>staff.map(a=>`<option value="${esc(a.id)}" ${value===a.id?'selected':''}>${esc(a.name)}</option>`).join('');
  // Poll only identifiers and revisions. A reassignment also invalidates an open record.
  let checking=false,activeLead:Lead|undefined;
  async function checkUpdates(){
    if(checking||document.hidden||root.classList.contains('hidden')||find('dialog')||selected.size)return;
    const version=generation;
    const current=activeLead;
    const form=find<HTMLFormElement>('.ld-log');
    if(current ? !form||form.inert : !find('#ldRows'))return;
    checking=true;
    try{
      const revisions=new Map<string,number>();
      for(let start=0;;start+=500){
        const {data,error}=await client.rpc('list_leads',current?{p_id:current.id}:{}).select('id,revision').range(start,start+499);
        if(error||!Array.isArray(data)||generation!==version||selected.size||find('dialog'))return;
        for(const row of data)revisions.set(row.id,row.revision);
        if(data.length<500)break;
      }
      if(current){
        if(!revisions.has(current.id)){
          dirty=false;
          toast('This lead is no longer assigned to you.');
          void open();
        }else if(!dirty&&!form.inert&&revisions.get(current.id)!==current.revision)void detail(current.id);
      }else{
        const changed=revisions.size!==all.length||all.some(l=>revisions.get(l.id)!==l.revision);
        if(changed)void open();
        else if(tab===2&&!find('#ldRows')?.contains(document.activeElement))renderRows();
      }
    }finally{checking=false;}
  }
  function stopWatching(){
    window.clearInterval(timer);activeLead=undefined;
    document.removeEventListener('visibilitychange',checkUpdates);
  }
  function watch(lead?:Lead){
    stopWatching();activeLead=lead;
    timer=window.setInterval(checkUpdates,20000);
    document.addEventListener('visibilitychange',checkUpdates);
  }
  // Resume the requested action only on an explicit discard. Escape keeps the draft.
  function allowDiscard(resume:()=>void){
    if(!dirty)return true;
    if(find('dialog')||find('.ld-log')?.inert)return false;
    const dialog=document.createElement('dialog');
    dialog.className='ld-discard';
    dialog.setAttribute('aria-labelledby','ldDiscardTitle');
    dialog.setAttribute('aria-describedby','ldDiscardText');
    const draft=find<HTMLSelectElement>('[name=response]').disabled?'follow-up':'call update';
    dialog.innerHTML=`<div class="ld-discard-icon"><svg width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M10.3 4.2a2 2 0 0 1 3.4 0l8 14A2 2 0 0 1 20 21H4a2 2 0 0 1-1.7-2.8zM12 9v4m0 4h.01"/></svg></div>
      <h2 id="ldDiscardTitle">Discard this ${draft}?</h2>
      <p id="ldDiscardText">You’ll lose your unsaved changes for <strong>${esc(activeLead?.full_name)}</strong>. Saved call history will stay intact.</p>
      <div class="ld-discard-actions"><button type="button" class="ld-btn" autofocus>Keep editing</button>
      <button type="button" class="ld-btn ld-drop">Discard update</button></div>`;
    root.append(dialog);
    const [keep,discard]=dialog.querySelectorAll('button');
    keep.onclick=()=>dialog.close();
    discard.onclick=()=>{
      dialog.close();dialog.remove();
      dirty=false;resume();
    };
    dialog.onclose=()=>dialog.remove();
    dialog.showModal();
    return false;
  }
  function clearDesk(){
    dirty=false;generation++;stopWatching();
    find<HTMLDialogElement>('dialog')?.close();root.replaceChildren();selected.clear();
  }
  function leave(resume:()=>void){
    if(!allowDiscard(resume))return false;
    clearDesk();return true;
  }
  function close(){clearDesk();all=[];staff=[];}
  async function open(manual=false){
    const version=++generation;
    stopWatching();
    selected.clear();
    const refresh=find('#ldRefresh');
    const spinning=manual&&refresh?new Promise<void>(done=>window.setTimeout(done,720)):null;
    if(refresh){refresh.disabled=true;refresh.setAttribute('aria-busy','true');}
    else root.innerHTML='<div class="ld-empty">Loading leads…</div>';
    const next:Lead[]=[];
    try{
      if(admin){
        const result=await client.rpc('lead_assistants');
        if(version!==generation)return;
        if(result.error)throw result.error;
        staff=result.data;
      }
      for(;;){
        const {data,error}=await client.rpc('list_leads').range(next.length,next.length+499);
        if(version!==generation)return;
        if(error)throw error;
        next.push(...data);
        if(data.length<500)break;
      }
      if(spinning)await spinning;
      if(version!==generation)return;
      const focused=find<HTMLInputElement>('.ld-search input');
      const caret=focused&&focused===document.activeElement?focused.selectionStart:null;
      all=next;
      list();
      if(caret!==null){const input=find<HTMLInputElement>('.ld-search input');input.focus();input.setSelectionRange(caret,caret);}
    }catch{
      if(version!==generation)return;
      root.innerHTML='<div class="ld-empty">Couldn’t load leads. <button class="ld-btn">Try again</button></div>';
      find('button').onclick=()=>void open();
    }
  }

  function dashboard(){
    const cards=[
      [1,'Fresh leads','No calls logged','M15 21v-2a4 4 0 0 0-4-4H7a4 4 0 0 0-4 4v2M13 7a4 4 0 1 1-8 0 4 4 0 1 1 8 0M19 7v6m-3-3h6'],
      [2,'In progress','Follow-ups','M21 12a9 9 0 1 1-18 0 9 9 0 1 1 18 0M12 7v5l3 2'],
      [4,'Positive leads','Questionnaires filled','M21 12a9 9 0 1 1-18 0 9 9 0 1 1 18 0M8 12l3 3 6-6'],
      [5,'Archived','Declined or unreachable','M4 9h16v11H4zM3 4h18v5H3zM10 13h4']
    ] as const;
    const overdue=all.filter(l=>timing(l.follow_up)==='Overdue').length;
    return `<div class="ld-overview">${cards.map(([index,name,subtitle,path])=>{
      const count=all.filter(l=>bucket(l)===index).length;
      return `<button data-tab="${index}" aria-pressed="${tab===index}">
        <span class="ld-symbol">${icon(path)}</span><span>${name}</span><strong>${count}</strong>
        <small>${subtitle}${index===2&&overdue?` · <em>${overdue} overdue</em>`:''}</small></button>`;
    }).join('')}</div>`;
  }
  function list(){
    const summary=admin?`<div class="ld-list-label"><h3>${tab===2?'In progress':tabs[tab]} <span>${all.filter(l=>inBucket(l,tab)).length}</span></h3>
        ${tab?`<button class="ld-link" data-tab="0">View all leads ${icon('M5 12h14m-6-6 6 6-6 6')}</button>`:''}</div>`:
        `<nav class="ld-tabs" aria-label="Lead lists">${tabs.map((t,i)=>`<button data-tab="${i}" aria-pressed="${tab===i}">${t} <b>${all.filter(l=>inBucket(l,i)).length}</b></button>`).join('')}</nav>`;

    root.innerHTML=`<div class="lead-heading"><div><h2>${admin?'Leads':'My leads'}</h2>
      ${admin?'':'<p>Manage your assigned calls and scheduled follow-ups.</p>'}</div>
      <div class="ld-actions"><button class="ld-btn" id="ldRefresh" aria-label="Refresh leads">${refreshIcon}</button>
      ${admin?`<button class="ld-btn primary" id="ldImport">${icon('M12 16V3m-5 5 5-5 5 5M4 14v6h16v-6')}Import Excel</button>`:''}</div></div>
      ${admin?dashboard():''}
      <div class="ld-panel">${summary}
      <div class="ld-bar"><label class="ld-search">${icon('M20 20l-5-5M17 10A7 7 0 1 1 3 10a7 7 0 0 1 14 0')}<input type="search" aria-label="Search leads" placeholder="Search name, phone or source" value="${esc(search)}"></label>
      ${admin?`<select id="ldOwner" aria-label="Filter by assistant"><option value="">All assistants</option>${staffOptions(owner)}</select>`:''}
      <select id="ldFilter" aria-label="Filter leads"><option value="">${tab===2?'All dates':'All responses'}</option>${options(tab===2?['Overdue','Due today','Upcoming']:tab===5?archiveReasons:['New',...responses,...outcomes,'Unanswered'],filter)}</select>
      <button id="ldReset" class="ld-link">Reset</button></div>
      <div id="ldRows"></div></div>`;
    find('#ldRefresh').onclick=()=>void open(true);
    if(admin){
      find('#ldImport').onclick=()=>assignmentDialog();
      find<HTMLSelectElement>('#ldOwner').onchange=e=>{owner=(e.target as HTMLSelectElement).value;resetRows();};
    }
    buttons('[data-tab]').forEach(b=>b.onclick=()=>{const next=Number(b.dataset.tab);tab=admin&&tab===next?0:next;search=filter=owner='';page=0;selected.clear();list();});
    find<HTMLInputElement>('input').oninput=e=>{search=(e.target as HTMLInputElement).value;resetRows();};
    find<HTMLSelectElement>('#ldFilter').onchange=e=>{filter=(e.target as HTMLSelectElement).value;resetRows();};
    find('#ldReset').onclick=()=>{search=filter=owner='';if(admin)tab=0;page=0;selected.clear();list();};
    renderRows();
    watch();
  }
  function resetRows(){page=0;selected.clear();renderRows();}
  function renderRows(){
    const matches=all.filter(l=>inBucket(l,tab)&&(!owner||l.assistant_id===owner)&&
      (!filter||[l.response,l.outcome,status(l),timing(l.follow_up)].includes(filter))&&
      [l.full_name,l.phone,l.source,l.email].join(' ').toLowerCase().includes(search.trim().toLowerCase()));
    matches.sort((a,b)=>tab===2?(a.follow_up?Date.parse(a.follow_up):Infinity)-(b.follow_up?Date.parse(b.follow_up):Infinity):Date.parse(b.updated_at)-Date.parse(a.updated_at)||a.full_name.localeCompare(b.full_name));
    page=Math.max(0,Math.min(page,Math.ceil(matches.length/25)-1));
    const rows=matches.slice(page*25,page*25+25);
    const check=(id:string,name:string,checked:boolean)=>admin?`<input type="checkbox" aria-label="${esc(name)}" data-check="${id}" ${checked?'checked':''}>`:'';
    find('#ldRows').innerHTML=`${selected.size?`<div class="ld-bulk"><b>${selected.size} selected</b><button class="ld-btn primary" id="ldBulkAssign">Assign leads</button></div>`:''}
      <div class="ld-scroll"><table><thead><tr>${admin?`<th>${check('all','Select page',!!rows.length&&rows.every(l=>selected.has(l.id)))}</th>`:''}<th>Lead</th><th>Source</th>${admin?'<th>Assigned to</th>':''}<th>Response</th><th>Next follow-up</th><th>Last updated</th><th></th></tr></thead>
      <tbody>${rows.map((l,i)=>`<tr data-row="${l.id}">
        ${admin?`<td>${check(l.id,'Select '+l.full_name,selected.has(l.id))}</td>`:''}
        <td><button class="ld-person" data-id="${l.id}"><span class="ld-avatar shade${i%4}">${initials(l.full_name)}</span><span>${esc(l.full_name)}<small>${esc(l.phone)}</small></span></button></td>
        <td>${esc(l.source||'—')}</td>${admin?`<td>${esc(l.owner_name)}</td>`:''}
        <td>${tag(l)}</td><td>${l.follow_up?`<b class="ld-time" data-time="${timing(l.follow_up)}">${timing(l.follow_up)}</b><small>${date(l.follow_up)}</small>`:'—'}</td>
        <td>${date(l.updated_at)}</td><td>${icon('M9 5l7 7-7 7')}</td></tr>`).join('')}</tbody></table></div>
      ${!rows.length?`<div class="ld-empty">${all.length?'No leads match this view.':admin?'Import an Excel workbook to assign your first leads.':'No leads assigned yet.'}</div>`:''}
      <div class="ld-foot"><span aria-live="polite">${rows.length?page*25+1:0}–${page*25+rows.length} of ${matches.length} leads</span><div><button class="ld-btn" id="ldPrev" ${!page?'disabled':''}>Previous</button> <button class="ld-btn" id="ldNext" ${page*25+25>=matches.length?'disabled':''}>Next</button></div></div>`;
    buttons('[data-row]').forEach(row=>row.onclick=e=>{
      if((e.target as Element).closest('td:has(input)'))return;
      void detail(row.dataset.row!);
    });
    root.querySelectorAll<HTMLInputElement>('[data-check]').forEach(c=>c.onchange=()=>{
      const ids=c.dataset.check==='all'?rows.map(l=>l.id):[c.dataset.check!];
      for(const id of ids)if(c.checked)selected.add(id);else selected.delete(id);
      renderRows();
    });
    if(admin&&selected.size)find('#ldBulkAssign').onclick=()=>assignmentDialog([...selected]);
    find('#ldNext').onclick=()=>{page++;renderRows();};
    find('#ldPrev').onclick=()=>{page--;renderRows();};
  }

  function assignmentDialog(ids?:string[],lead?:Lead){
    if(!admin||find('dialog'))return;
    if(dirty)return toast('Save your call update before reassigning.',true);
    const importing=!ids;
    const dialog=document.createElement('dialog');
    dialog.className='lead-modal ld-distribute';
    dialog.setAttribute('aria-labelledby','ldAssignTitle');
    const title=importing?'Import leads':lead?'Reassign lead':'Assign leads';
    const label=importing?'Import and assign':'Assign';
    dialog.innerHTML=`<header><h2 id="ldAssignTitle">${title}</h2><button type="button" aria-label="Close assignment">×</button></header>
      <form class="ld-import">
      <div class="ld-setup">
        ${importing?`<div class="ld-workbook">
          <div><h3>Excel workbook</h3><button type="button" class="ld-link" id="ldTemplate">${icon('M12 3v12m-5-5 5 5 5-5M4 15v5h16v-5')}Template</button></div>
          <small>Include Full name and Phone with country code. Email, Source and Notes are optional.</small>
          <input type="file" aria-label="Choose Excel workbook" accept=".xlsx" required>
          <small>First sheet only · Up to 1,000 leads · 3 MB</small>
          <div id="ldPreview" role="status"></div>
        </div>`:`<p>${lead?esc(lead.full_name)+' · Currently assigned to '+esc(lead.owner_name):ids.length+' selected leads'}</p>`}
        <fieldset class="ld-agents"><legend id="ldAssignLabel">Assign to</legend>
          <button class="ld-toggle" type="button" aria-expanded="false" aria-labelledby="ldAssignLabel ldNames" aria-controls="ldPeople" ${staff.length?'':'disabled'}>
            <span id="ldNames"></span>${icon('M6 9l6 6 6-6')}</button>
          <div id="ldPeople" hidden>
            ${!lead&&ids?.length!==1?'<label class="ld-all"><input type="checkbox" id="ldAll">All</label>':''}
            ${staff.map((a,i)=>`<label><input type="checkbox" data-agent value="${a.id}" ${lead?.assistant_id===a.id?'disabled':''}>
              <span aria-hidden="true" class="ld-avatar shade${i%4}">${initials(a.name)}</span><span>${esc(a.name)}</span></label>`).join('')}
          </div>
          ${staff.length?'':'<small>Add an active tax assistant in Users first.</small>'}
        </fieldset>
        <fieldset class="ld-method" hidden><legend>Assign Type</legend>
          <div><label><input type="radio" name="split" value="equal" checked>Equally Assign</label>
          <label><input type="radio" name="split" value="custom">Custom Assign</label></div>
        </fieldset>
        <div class="ld-split"></div>
        <div role="alert" id="ldAllocationError"></div>
      </div>
      <footer><div class="ld-totals" aria-live="polite"></div>
        <button class="ld-btn primary" type="submit" disabled>${label}</button></footer></form>`;
    root.append(dialog);
    const form=find<HTMLFormElement>('dialog form');
    const fileField=find<HTMLInputElement>('dialog input[type=file]');
    const preview=find('#ldPreview'),submit=find('dialog [type=submit]'),close=find('dialog header button');
    const errorText=find('#ldAllocationError');
    const inputs=new Map<string,string>();
    const checks=[...dialog.querySelectorAll<HTMLInputElement>('[data-agent]')];
    const toggle=find('.ld-toggle'),menu=find('#ldPeople'),everyone=find<HTMLInputElement>('#ldAll');
    function expand(show:boolean){
      toggle.setAttribute('aria-expanded',String(show));
      menu.hidden=!show;
      if(show)menu.scrollIntoView({block:'nearest'});
    }
    toggle.onclick=()=>expand(menu.hidden);
    dialog.addEventListener('click',e=>{
      if(!(e.target as Element).closest('.ld-agents'))expand(false);
    });
    dialog.addEventListener('keydown',e=>{
      if(e.key==='Escape'&&!menu.hidden){
        e.preventDefault();expand(false);toggle.focus();
      }
    });
    // Let pointer clicks land before collapsing the list above their target.
    dialog.addEventListener('keyup',e=>{
      if(e.key==='Tab'&&!(e.target as Element).closest('.ld-agents'))expand(false);
    });
    if(everyone)everyone.onchange=()=>{
      for(const c of checks)c.checked=everyone.checked;
      distribute();
    };
    let batch:ReturnType<typeof import('./lead-import').parseLeads>|undefined;
    let parsing=0,busy=false;
    const total=()=>ids?.length??batch?.rows.length??0;
    function calculate(){
      const people=checks.filter(c=>c.checked).map(c=>c.value);
      return allocateLeads(total(),people,(form.elements.namedItem('split') as RadioNodeList).value==='custom'?'custom':'equal',inputs);
    }
    function update(){
      const {assigned,remaining,valid,plan}=calculate();
      const over=remaining<0;
      find('.ld-totals').innerHTML=`<span>Total <b>${total()}</b></span><span>Assigned <b>${assigned}</b></span>
        <span class="${over?'over':valid?'ready':''}">Remaining <b>${remaining}</b></span>`;
      errorText.textContent=over?`Reduce the allocation by ${-remaining}.`:
        total()&&plan.length&&remaining===0&&!valid?'Enter a whole number for each assistant.':'';
      submit.disabled=busy||!valid;
    }
    function distribute(){
      const {plan}=calculate();
      const names=checks.flatMap((c,i)=>c.checked?[staff[i].name]:[]);
      if(everyone){
        everyone.checked=names.length>0&&names.length===checks.length;
        everyone.indeterminate=names.length>0&&!everyone.checked;
      }
      find('#ldNames').textContent=names.length===0?'Choose assistants':
        names.length===1?names[0]:everyone?.checked?`All assistants (${names.length})`:
        names.length===2?names.join(', '):`${names.length} assistants selected`;
      const multi=plan.length>1;
      const manual=multi&&form.querySelector<HTMLInputElement>('input[value="custom"]')!.checked;
      find('.ld-method').hidden=!multi;
      const wrap=find('.ld-split');
      wrap.hidden=!multi;
      wrap.innerHTML=multi?plan.map(({assistant,count})=>{
        const name=esc(staff.find(a=>a.id===assistant)!.name);
        return `<label>${name}${manual?`<input type="number" inputmode="numeric" aria-label="Lead count for ${name}" min="0" max="${total()}" step="1" required data-person="${assistant}" value="${esc(inputs.get(assistant))}" placeholder="0">`:`<b>${count} ${count===1?'lead':'leads'}</b>`}</label>`;
      }).join(''):'';
      for(const control of wrap.querySelectorAll<HTMLInputElement>('input')){
        control.oninput=()=>{inputs.set(control.dataset.person!,control.value);update();};
      }
      update();
    }
    checks.forEach(c=>c.onchange=()=>{
      if(!everyone&&c.checked){
        checks.forEach(other=>{if(other!==c)other.checked=false;});
        expand(false);toggle.focus();
      }
      distribute();
    });
    dialog.querySelectorAll<HTMLInputElement>('[name=split]').forEach(c=>c.onchange=distribute);
    dialog.onclose=()=>dialog.remove();
    dialog.oncancel=e=>{if(busy)e.preventDefault();};
    close.onclick=()=>dialog.close();
    if(importing){
      find('#ldTemplate').onclick=async()=>{
        try{(await import('./lead-import')).downloadTemplate();}catch{errorText.textContent='Could not create the template. Please try again.';}
      };
      fileField.onchange=async()=>{
        const file=fileField.files?.[0],attempt=++parsing;
        batch=undefined;inputs.clear();preview.textContent='';distribute();
        if(!file)return;
        if(!/\.xlsx$/i.test(file.name)||file.size>3*1024*1024){preview.textContent='Choose an .xlsx file up to 3 MB.';return;}
        preview.textContent='Checking workbook…';
        try{
          const parser=await import('./lead-import');
          const bytes=await file.arrayBuffer();
          if(attempt!==parsing||!dialog.open)return;
          const parsed=parser.parseLeads(bytes);
          const existing=new Set(all.map(row=>row.phone));
          const rows=parsed.rows.filter(row=>!existing.has(row.phone));
          batch={rows,skipped:parsed.skipped+parsed.rows.length-rows.length};
          preview.textContent=`${rows.length} ready to import · ${batch.skipped} duplicate${batch.skipped===1?'':'s'} skipped`;
          distribute();
        }catch(e){if(attempt===parsing)preview.textContent=e instanceof Error?e.message:'Unable to read this workbook.';}
      };
    }
    form.onsubmit=async e=>{
      e.preventDefault();
      const {plan,valid}=calculate();
      if(!valid||busy||!form.checkValidity())return;
      busy=true;submit.disabled=close.disabled=true;find('.ld-setup').inert=true;
      submit.textContent='Assigning…';
      const {data,error}=await client.rpc('distribute_leads',{p_plan:plan.filter(a=>a.count>0),p_ids:ids??null,p_rows:batch?.rows??null});
      if(!dialog.isConnected)return;
      if(error){
        busy=false;close.disabled=false;find('.ld-setup').inert=false;submit.textContent=label;update();
        errorText.textContent=error.message;return;
      }
      dialog.close();selected.clear();
      toast(importing?`${data} imported · ${batch!.skipped} duplicate${batch!.skipped===1?'':'s'} skipped.`:`${data} lead${data===1?'':'s'} reassigned.`);
      if(importing){tab=page=0;filter=owner=search='';}
      if(lead)void detail(lead.id);else void open();
    };
    distribute();dialog.showModal();
  }

  async function detail(id:string){
    stopWatching();
    const version=++generation;
    const {data,error}=await client.rpc('list_leads',{p_id:id});
    if(version!==generation)return;
    const l:Lead=data?.[0];
    if(error||!l){dirty=false;toast('This lead is unavailable.',true);void open();return;}
    const attempts=priorAttempts(l);
    const canArchive=!admin&&!!l.follow_up&&attempts>=2;
    const readOnly=archived(l)&&!admin;
    window.scrollTo(0,0);
    root.innerHTML=`<div class="ld-profile ld-panel">
        <div class="ld-identity">
          <button type="button" id="ldBack" aria-label="Back to ${tabs[tab]}" title="Back to ${tabs[tab]}">${icon('M20 12H4m7-7-7 7 7 7')}</button>
          <span class="ld-avatar">${initials(l.full_name)}</span>
          <div><div class="ld-trail"><button id="ldListName">${tabs[tab]}</button>${icon('M9 5l7 7-7 7')}Lead details</div>
          <h2>${esc(l.full_name)}</h2><small>${archived(l)?esc(l.phone):`<a href="tel:${esc(l.phone)}">${esc(l.phone)}</a>`}</small></div>${tag(l)}
        </div>
        <div class="ld-actions">
          ${admin?'<button class="ld-btn" id="ldAssignOne">Reassign</button>':''}
          ${!archived(l)?`<button class="ld-btn primary" id="ldSchedule">${calendarIcon}${l.follow_up?'Reschedule':'Schedule follow-up'}</button>`:''}
        </div></div>
      <div class="ld-columns"><div>
        <section class="ld-panel ld-section"><h3>Lead details</h3>
          <dl class="ld-pairs">${pair('Source',l.source)}${pair('Assigned to',l.owner_name)}${pair('Added',date(l.created_at))}${pair('Next follow-up',date(l.follow_up))}
          ${admin?pair('Email',l.email):''}${pair('Notes',l.notes)}</dl>

        </section>
        <section class="ld-panel ld-section"><h3>Activity & comments</h3>
          ${(l.history||[]).map(a=>`<article class="ld-entry"><strong>${esc(a.author)}</strong> <small>${date(a.created_at)}</small>
          <div>${esc(a.response)}${a.outcome?' · '+esc(a.outcome):''}${a.other?' — '+esc(a.other):''}</div>
          ${a.follow_up?`<b>${isFinal(a.outcome)?'Outcome recorded for':'Scheduled for'} ${date(a.follow_up)}</b>`:''}<p>${esc(a.comment)}</p></article>`).join('')}
          <article class="ld-entry"><strong>Lead imported</strong><small>${date(l.created_at)}</small></article>
        </section></div>
        <form class="ld-panel ld-section ld-log">
          ${readOnly?`<h3>Archived</h3><p>${esc(status(l))} · No further calls scheduled.</p>`:`<h3>Log a call</h3>
          ${!admin&&l.follow_up?`<p class="ld-attempts">${attempts} follow-up${attempts===1?'':'s'} logged · Attempt ${attempts+1}</p>`:''}
          <label>Call response<select name="response" required><option value="">Select response</option>${options(responses)}</select></label>
          <label hidden>Outcome<select name="outcome"><option value="">Select outcome</option>${options(outcomes)}</select></label>
          <label hidden>Specify outcome<input name="other" maxlength="200" placeholder="What happened?" pattern=".*\\S.*"></label>
          ${canArchive?`<label class="ld-archive-check" hidden><input type="checkbox" name="archive"><span>Archive as unanswered<small>End follow-ups and keep the call history.</small></span></label>`:''}
          <div class="ld-when" hidden>
            <label><span id="ldDateLabel">Follow-up date</span><input type="date" name="follow" required></label>
            <label>Time<input type="time" name="time" required></label>
            <small>${esc(Intl.DateTimeFormat().resolvedOptions().timeZone)}</small>
          </div>
          <label>Comments<textarea name="comment" rows="5" maxlength="2000" placeholder="Add notes from the conversation…"></textarea></label>
          <button class="ld-btn primary" type="submit">Save call update</button>`}
        </form></div>`;
    watch(l);
    if(admin)find('#ldAssignOne').onclick=()=>assignmentDialog([id],l);
    find('#ldListName').onclick=()=>find('#ldBack').click();
    const back=()=>{if(leave(back))void open();};
    find('#ldBack').onclick=back;
    if(readOnly)return;
    const form=find<HTMLFormElement>('.ld-log');
    const archive=form.querySelector<HTMLInputElement>('[name=archive]');
    const field=(name:string)=>form.elements.namedItem(name) as HTMLInputElement|HTMLSelectElement;
    function conditional(name:string,visible:boolean){
      const control=field(name);
      control.disabled=control.parentElement!.hidden=!visible;control.required=visible;
      if(!visible)control.value='';
    }
    const schedule=find('#ldSchedule');
    const follow=field('follow') as HTMLInputElement;
    const time=field('time') as HTMLInputElement;
    let scheduling=false;
    const submit=form.querySelector('button[type=submit]')!;
    const toggleSchedule=(on:boolean)=>{
      scheduling=on;
      form.querySelector('h3')!.textContent=on?'Schedule follow-up':'Log a call';
      submit.textContent=on?'Save follow-up':'Save call update';
      schedule.textContent=on?'Return to call log':l.follow_up?'Reschedule':'Schedule follow-up';
      if(!on)schedule.insertAdjacentHTML('afterbegin',calendarIcon);
      const response=field('response');
      response.disabled=response.parentElement!.hidden=on;
      if(on)response.value='';
      sync();
      if(on){
        if(l.follow_up){
          const local=new Date(l.follow_up);
          const iso=new Date(local.getTime()-local.getTimezoneOffset()*60000).toISOString();
          follow.value=iso.slice(0,10);time.value=iso.slice(11,16);
        }
        follow.focus();
        try{follow.showPicker?.();}catch{/* The native calendar remains available in the field. */}
      }
    };
    const switchForm=()=>{
      if(!allowDiscard(switchForm))return;
      form.reset();toggleSchedule(!scheduling);
      baseline=snapshot();
    };
    if(schedule)schedule.onclick=switchForm;
    function sync(){
      conditional('outcome',field('response').value==='Call Answered');
      conditional('other',field('outcome').value==='Other');
      const response=field('response').value;
      if(archive){
        const eligible=!scheduling&&missed.includes(response);
        archive.disabled=archive.parentElement!.hidden=!eligible;
        if(!eligible)archive.checked=false;
        submit.textContent=archive.checked?'Save and archive':scheduling?'Save follow-up':'Save call update';
      }
      const scheduled=!archive?.checked&&(scheduling||!!response&&response!=='Wrong Number');
      const final=isFinal(field('outcome').value);
      const dateLabel=find('#ldDateLabel');
      const previous=dateLabel.textContent==='Outcome date';
      dateLabel.textContent=final?'Outcome date':'Follow-up date';
      if(final!==previous){
        const now=new Date();
        const iso=new Date(now.getTime()-now.getTimezoneOffset()*60000).toISOString();
        follow.value=final?iso.slice(0,10):'';
        time.value=final?iso.slice(11,16):'';
      }
      find('.ld-when').hidden=!scheduled;
      conditional('follow',scheduled);
      conditional('time',scheduled);
      if(scheduled&&!time.value)time.value='10:00';
    }
    sync();
    const snapshot=()=>JSON.stringify([...new FormData(form)]);
    let baseline=snapshot();
    form.oninput=()=>{dirty=snapshot()!==baseline;};
    form.onchange=e=>{
      if(e.target===field('response')||e.target===field('outcome')||e.target===archive)sync();
      dirty=snapshot()!==baseline;
    };
    form.onsubmit=async e=>{
      e.preventDefault();if(form.inert)return;
      const value=(name:string)=>field(name).value.trim()||null;
      const when=value('follow')?new Date(follow.value+'T'+time.value):null;
      if(when&&!Number.isFinite(when.getTime()))return toast('Check the follow-up date and time.',true);
      const payload={p_id:id,p_revision:l.revision,p_response:scheduling?'Scheduled':value('response'),p_outcome:scheduling?'Follow up':value('outcome'),
        p_other:value('other'),p_follow_up:when?.toISOString()??null,p_comment:value('comment')};
      form.inert=true;
      const finishing=archive?.checked;
      const result=finishing?await client.rpc('archive_unanswered_lead',{
        p_id:id,p_revision:l.revision,p_response:payload.p_response,p_comment:payload.p_comment
      }):await client.rpc('log_lead_call',payload);
      form.inert=false;
      if(!form.isConnected)return;
      if(result.error){toast(result.error.message,true);return;}
      dirty=false;
      const dest=finishing?5:bucket({response:payload.p_response,outcome:payload.p_outcome,follow_up:payload.p_follow_up});
      toast(scheduling?'Follow-up scheduled.':`Call saved · ${tabs[dest]}`);
      if(!admin||tab!==0)tab=dest;
      if(!admin&&payload.p_outcome==='Not interested')tab=3;
      page=0;filter=search=owner='';
      if(!admin&&dest===5){void open();return;}
      void detail(id);
    };
  }
  return {open,leave,close};
}
