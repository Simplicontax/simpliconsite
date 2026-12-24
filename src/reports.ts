import type {SupabaseClient} from '@supabase/supabase-js';

type Group={owner:string;stage:string;total:number;source?:string;priority?:string};
type Report={leads:Group[];tickets:Group[]};
const esc=(s:string)=>s.replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;');
const sum=(rows:Group[],...stages:string[])=>rows.reduce((n,r)=>n+(!stages.length||stages.includes(r.stage)?r.total:0),0);
const pct=(n:number,total:number)=>total?Number((100*n/total).toFixed(1))+'%':'—';
const leadStages=['Fresh','In progress','Questionnaire filled','Wrong Number','Not interested','Unanswered'];
const ticketStages=['New','In progress','Pending','In review','Awaiting client','Completed'];
const stat=(title:string,value:number|string,note:string)=>`<div><span>${title}</span><strong>${value}</strong><small>${note}</small></div>`;

function chart(title:string,rows:Group[],stages:string[],priority=false){
  const total=sum(rows);
  return `<section class="ld-panel report-chart"><h3>${title}</h3>${stages.map(stage=>{
    const n=priority?sum(rows.filter(r=>r.priority===stage)):sum(rows,stage);
    return `<div class="rp-line"><span>${stage}</span><div><i style="width:${total?100*n/total:0}%"></i></div><b>${n}</b><small>${pct(n,total)}</small></div>`;
  }).join('')}</section>`;
}

function breakdown(data:Group[],key:'owner'|'source',leads:boolean){
  const groups=new Map<string,Group[]>();
  for(const row of data){
    const title=row[key]||'Unknown';
    if(!groups.has(title))groups.set(title,[]);
    groups.get(title)!.push(row);
  }
  const columns=leads?['Total','Fresh','In progress','Positive','Archived','Conversion']:['Total','Open','In review','Awaiting client','Completed','Completion'];
  const sorted=[...groups.entries()].sort(([a,x],[b,y])=>sum(y)-sum(x)||a.localeCompare(b));
  function cells(rows:Group[]){
    const total=sum(rows);
    const values=leads?[total,sum(rows,'Fresh'),sum(rows,'In progress'),sum(rows,'Questionnaire filled'),sum(rows,'Wrong Number','Not interested','Unanswered'),pct(sum(rows,'Questionnaire filled'),total)]:
      [total,sum(rows,'New','Pending','In progress'),sum(rows,'In review'),sum(rows,'Awaiting client'),sum(rows,'Completed'),pct(sum(rows,'Completed'),total)];
    return values.map(v=>`<td>${v}</td>`).join('');
  }
  return `<div class="rp-scroll"><table><thead><tr><th>${leads?key==='owner'?'Assistant':'Source':'Ticket owner'}</th>${columns.map(c=>`<th>${c}</th>`).join('')}</tr></thead>
    <tbody>${sorted.map(([name,rows])=>`<tr><th scope="row">${esc(name)}</th>${cells(rows)}</tr>`).join('')}</tbody>
    <tfoot><tr><th>All</th>${cells(data)}</tr></tfoot></table></div>`;
}

export function reports(client:SupabaseClient){
  const root=document.getElementById('reportsView')!;
  let generation=0;
  function close(){generation++;root.replaceChildren();}
  function open(){
    root.innerHTML=`<div class="lead-heading"><div><h2>Reports</h2><p>Current results for leads and tickets created during the selected period.</p></div>
      <div class="ld-actions"><select aria-label="Reporting period"><option value="0">All time</option><option value="1">Today</option><option value="7">Last 7 days</option><option value="30">Last 30 days</option><option value="90">Last 90 days</option></select>
      <button class="rp-refresh">Refresh</button></div></div>
      <div class="rp-body" aria-live="polite"></div>`;
    const period=root.querySelector('select')!;
    const refresh=root.querySelector('button')!;
    const body=root.querySelector<HTMLElement>('.rp-body')!;
    let grouping:'owner'|'source'='owner';
    async function load(){
      const request=++generation;
      const days=Number(period.value);
      const start=new Date(),end=new Date();
      start.setHours(0,0,0,0);start.setDate(start.getDate()+1-days);
      end.setHours(24,0,0,0);
      refresh.disabled=true;refresh.textContent='Updating…';
      const {data,error}=await client.rpc('admin_work_reports',{p_from:days?start.toISOString():null,p_until:days?end.toISOString():null});
      if(request!==generation)return;
      refresh.disabled=false;refresh.textContent='Refresh';
      if(error||!data){body.textContent='Unable to load reports. Please refresh.';return;}
      const {leads,tickets}=data as Report;
      const converted=sum(leads,'Questionnaire filled'),completed=sum(tickets,'Completed');
      body.innerHTML=`<div class="rp-summary ld-panel">
        ${stat('Total leads',sum(leads),sum(leads,'In progress')+' in progress')}
        ${stat('Lead conversion',pct(converted,sum(leads)),converted+(converted===1?' questionnaire filled':' questionnaires filled'))}
        ${stat('Total tickets',sum(tickets),(sum(tickets)-completed)+' outstanding')}
        ${stat('Ticket completion',pct(completed,sum(tickets)),completed+' completed')}
      </div>
      <div class="rp-grid">${chart('Lead outcomes',leads,leadStages)}${chart('Ticket status',tickets,ticketStages)}</div>
      <section class="ld-panel rp-table"><header><h3>Lead conversion</h3><select aria-label="Group leads by"><option value="owner">By assistant</option><option value="source">By source</option></select></header>
        <div id="rpLeads">${breakdown(leads,grouping,true)}</div></section>
      <section class="ld-panel rp-table"><header><h3>Tickets by owner</h3></header>${breakdown(tickets,'owner',false)}</section>
      ${chart('Ticket priority',tickets,['Urgent','High','Normal','Low'],true)}`;
      const group=body.querySelector('select')!;
      group.value=grouping;
      group.onchange=()=>{
        grouping=group.value==='source'?'source':'owner';
        body.querySelector('#rpLeads')!.innerHTML=breakdown(leads,grouping,true);
      };
    }
    period.onchange=refresh.onclick=()=>void load();
    void load();
  }
  return {open,close};
}
