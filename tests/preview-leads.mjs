// In-memory fixtures for the local staff preview only.
export function previewLeads(profiles,getTickets){
 const agents=()=>profiles.filter(p=>p.staff_role==='assistant'&&p.active&&!p.removed_at);
 const date=offset=>new Date(Date.now()+offset*3600000).toISOString();
 const names=['Aarav Mehta','Olivia Bennett','Nisha Patel','Daniel Brooks','Meera Nair','James Carter','Ananya Rao','Noah Wilson','Riya Kapoor','Cameron Lee','Aisha Khan','Sofia Cruz','Arjun Shah','Ethan Morris','Isabel Reyes','Dev Kumar'];
 const rows=names.map((full_name,i)=>{
   const agent=agents()[i>=13?1:0];
   const outcome=[null,'Follow up',null,null,'Follow up',null,'Follow up','Not interested','Questionnaire filled',null,'Other',null,null,'Follow up'][i]??null;
   const response=outcome?'Call Answered':({2:'Voice Mail',3:'Line Busy',5:'Switched Off',9:'Wrong Number'})[i]||null;
   const follow_up=outcome==='Follow up'?date(({1:-22,4:0.4,6:48,13:36})[i]):[2,3,5,10].includes(i)?date(i===2?-1:i*4):null;
   return {id:crypto.randomUUID(),full_name,phone:'+120255501'+(10+i),email:'lead'+i+'@example.test',
    source:['Referral','Website','Webinar','Campaign'][i%4],notes:['Interested in individual filing.','Prefers afternoon calls.','First year filing in the US.'][i%3],
    created_at:date(-120-i),updated_at:date(-i-1),assistant_id:agent.id,owner_name:agent.full_name,
    revision:0,response,outcome,follow_up,history:response?[{author:agent.full_name,created_at:date(-i-1),response,outcome,follow_up,
      comment:outcome==='Follow up'?'Requested a callback after collecting their documents.':outcome==='Not interested'?'Please do not call again.':outcome==='Other'?'Asked about business services.':null}]:[]};
 });
 rows[2].history.push({author:rows[2].owner_name,created_at:date(-50),response:'Line Busy',follow_up:date(-3),comment:'Try again in the afternoon.'});
 return async function handle(name,self,posted,url,json){
   const admin=self.role==='admin';
   if(!admin&&self.staff_role!=='assistant')return json([],403);
   const body=await posted();
   const mine=l=>admin||self.id===l.assistant_id;
   if(name==='list_leads'){
     const start=Number(url.searchParams.get('offset')||0);
     return json(rows.filter(l=>mine(l)&&(!body.p_id||l.id===body.p_id)).slice(start,start+500).map(l=>({...l,email:admin?l.email:null,history:body.p_id?l.history:null})));
   }
   const now=date(0);
   if(name==='archive_unanswered_lead'){
     const l=rows.find(l=>l.id===body.p_id&&mine(l));
     if(admin||!l?.follow_up||l.revision!==body.p_revision||!['Voice Mail','Line Busy','Switched Off'].includes(body.p_response))return json([],403);
     let attempts=0;
     for(const call of l.history){
       if(call.response==='Wrong Number'||['Unanswered','Not interested','Questionnaire filled'].includes(call.outcome))break;
       if(call.follow_up&&call.response!=='Reassigned')attempts++;
     }
     if(attempts<2)return json([],403);
     const call={response:body.p_response,outcome:'Unanswered',follow_up:null};
     Object.assign(l,call,{updated_at:now,revision:l.revision+1});
     l.history.unshift({...call,created_at:now,author:self.full_name,comment:body.p_comment});
     return json(null);
   }
   if(name==='log_lead_call'){
     const l=rows.find(l=>l.id===body.p_id&&mine(l));
     if(!l||l.revision!==body.p_revision)return json({message:'Lead changed. Refresh the list.'},409);
     const call={response:body.p_response,outcome:body.p_outcome,follow_up:body.p_follow_up};
     Object.assign(l,call,{updated_at:now,revision:l.revision+1});
     if(['Not interested','Questionnaire filled'].includes(call.outcome))l.follow_up=null;
     l.history.unshift({...call,created_at:now,author:self.full_name,other:body.p_other,comment:body.p_comment});
     return json(null);
   }
   if(!admin)return json([],403);
   if(name==='admin_work_reports'){
     const inPeriod=value=>(!body.p_from||value>=body.p_from)&&(!body.p_until||value<body.p_until);
     const stages={new:'New',pending_for_review:'In review',waiting_for_client:'Awaiting client',completed:'Completed'};
     return json({
       leads:rows.filter(l=>inPeriod(l.created_at)).map(l=>({owner:l.owner_name,source:l.source,
         stage:l.response==='Wrong Number'?'Wrong Number':['Not interested','Unanswered','Questionnaire filled'].includes(l.outcome)?l.outcome:l.response||l.follow_up?'In progress':'Fresh',total:1})),
       tickets:getTickets().filter(t=>inPeriod(t.created_at||t.updated_at)).map(t=>({owner:profiles.find(p=>p.id===t.assigned_to)?.full_name||'Unassigned',priority:t.priority,stage:stages[t.status]||'In progress',total:1}))
     });
   }
   if(name==='lead_assistants')return json(agents().map(p=>({id:p.id,name:p.full_name})));
   if(name==='distribute_leads'){
     const importing=Array.isArray(body.p_rows);
     const items=body.p_rows??body.p_ids;
     const plan=body.p_plan;
     if(!items.length||!plan.every(p=>Number.isInteger(p.count)&&p.count>0&&agents().some(a=>a.id===p.assistant))
        ||plan.reduce((n,p)=>n+p.count,0)!==items.length)return json({message:'Check the assignments.'},400);
     if(importing&&items.some(item=>rows.some(r=>r.phone===item.phone)))return json({message:'Refresh leads and upload again.'},409);
     let start=0,changed=0;
     for(const {assistant,count} of plan){
       const part=items.slice(start,start+count);start+=count;
       await handle(importing?'import_leads':'assign_leads',self,async()=>({p_assistant:assistant,p_rows:part,p_ids:part}),url,n=>{changed+=n;});
     }
     return json(changed);
   }
   const owner=agents().find(a=>a.id===body.p_assistant);
   if(!owner)return json({message:'Choose an active assistant.'},400);
   let count=0;
   if(name==='import_leads'){
     for(const item of body.p_rows){
       if(rows.some(l=>l.phone===item.phone))continue;
       rows.push({...item,id:crypto.randomUUID(),created_at:now,updated_at:now,assistant_id:owner.id,owner_name:owner.full_name,history:[],revision:0});
       count++;
     }
   }else if(name==='assign_leads'){
     for(const l of rows.filter(l=>body.p_ids.includes(l.id)&&l.assistant_id!==owner.id)){
       Object.assign(l,{assistant_id:owner.id,owner_name:owner.full_name,updated_at:now,revision:l.revision+1});
       l.history.unshift({created_at:now,author:self.full_name,response:'Reassigned',comment:'Assigned to '+owner.full_name});count++;
     }
   }
   return json(count);
 };
}
