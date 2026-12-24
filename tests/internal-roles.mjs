import {PGlite} from '@electric-sql/pglite';
import fs from 'node:fs';
// Local in-memory smoke test. Requires @electric-sql/pglite. Run from the repository root.
const db=new PGlite();const run=s=>db.exec(s);
try{
await run(`create role anon;create role authenticated;create role service_role bypassrls;create schema auth; create schema storage;create publication supabase_realtime;
create table auth.sessions(id uuid primary key,user_id uuid,user_agent text,ip inet default '192.0.2.10',not_after timestamptz);
create function auth.jwt() returns jsonb language sql stable as $$select jsonb_build_object('session_id',current_setting('app.sid',true))$$;
create table auth.users(id uuid primary key,email text,raw_user_meta_data jsonb, raw_app_meta_data jsonb);
create function auth.uid() returns uuid language sql stable as $$select current_setting('app.uid',true)::uuid$$;
create table storage.objects(name text, bucket_id text,metadata jsonb,owner_id text);
alter table storage.objects enable row level security;
create table storage.buckets(id text primary key,name text, public boolean,file_size_limit bigint,allowed_mime_types text[]);
create function storage.foldername(text) returns text[] language sql as $$select string_to_array($1,'/')$$;
create function storage.extension(text) returns text language sql as $$select 'pdf'::text$$;
grant usage on schema storage,auth to authenticated;grant select,insert on storage.objects to authenticated;`);
for(const f of fs.readdirSync('supabase/migrations').sort()){if(!f.endsWith('.sql'))continue;await run(fs.readFileSync('supabase/migrations/'+f,'utf8').replace('create extension if not exists pgcrypto;',''));}
console.log('Migrated');

const ids=Array.from({length:9},(_,i)=>"'00000000-0000-4000-8000-00000000000"+i+"'");
const [admin,prep,review,assist,client,other,ticket]=ids;
const act=async (id,sid=id)=>run('reset role; set role authenticated; set app.uid='+id+'; set app.sid='+sid);
const count=async (table,n)=>{const c=(await db.query('select count(*) as n from '+table)).rows[0].n;if(+c!==n)throw Error(table+' got '+c+' expected '+n)};
const deny=async s=>{try{await run(s)}catch(e){console.log('denied',e.message);return}throw Error('Should fail: '+s)};
for(const [i,name] of ['info','prep','review','assistant','client','second'].entries()){
await run("insert into auth.users(id,email) values("+ids[i]+",'"+name+(i===4?'@example.org':'@simplicontax.com')+"')");
}
await run("insert into auth.sessions select id,id,'Desktop browser' from auth.users");
await deny("update profiles set role='admin' where id="+client);
await run(`update profiles set role='admin' where id=${admin};
update profiles set role='team',staff_role=case id when ${prep} then 'preparer' when ${assist} then 'assistant' else 'reviewer' end where id not in (${client},${admin});
insert into tax_organizer_signups(id,email,user_id,answers) values(gen_random_uuid(),'client@example.org',${client},'{"countryCode":"+1","phone":"000"}');`);
// Assignment starts at signup and survives the client leaving midway through Level 2.
await count(`organizer_assignments where client_id=${client} and assistant_id=${assist}`,1);
// Only unassigned drafts move when a new assistant becomes available.
await run("begin");
await run(`update profiles set active=false where id=${assist};`);
await count('organizer_assignments',0);
await run(`update profiles set staff_role='assistant' where id=${other};
  update profiles set active=true where id=${assist};`);
await count(`organizer_assignments where assistant_id=${other}`,1);
await run(`update profiles set staff_role='reviewer' where id=${other};`);
await count(`organizer_assignments where assistant_id=${assist}`,1);
await run("rollback");
await act(client);
const edit=(id,from,to,name='Customer',phone='202-555-0101')=>
  `select edit_user_profile(${id},'${from}','${to}','${name}','${phone}','Manager')`;
const customer='client@example.org';
for(const who of [client,prep,review,assist]){
  await act(who);
  await deny(`update profiles set phone='123', full_name='Changed' where id=${who}`);
  await deny(edit(client,customer,customer));
  await deny('select * from pending_profile_edits');
}
await act(admin);
await deny(edit(prep,'prep@simplicontax.com','prep@example.org'));
await deny(edit(admin,'info@simplicontax.com','contact@simplicontax.com'));
await deny(edit(client,customer,'prep@simplicontax.com'));
await run(edit(client,customer,customer));
await run(edit(prep,'prep@simplicontax.com','prep@simplicontax.com','Staff member',''));
await count("portal_profiles where full_name='Staff member' and job_title='Manager'",1);
await act(client);
await run(`insert into tickets(id,requester_id,subject,description,country,tax_year) values(${ticket},${client},'test','abc','India',2025)`);
await act(admin);
await count("workspace_access(true) a where a='admin'",1);
await run(`select assign_tax_experts(${ticket},${prep},${review})`);
const request=async (who,sid=who)=>{
  await act(who,sid);
  await count("workspace_access(false) a where a='approval_required'",1);
  await run('select staff_check_in(); select staff_check_in()');
  await count('portal_profiles',0);
  await count('portal_tickets',0);
  await count('organizer_calls()',0);
  await deny("select * from admin_staff_logins()");
  await deny("select manage_staff_login('revoke_all')");
  await deny("select * from staff_logins");
  await act(admin);
  const rows=(await db.query("select request_id from admin_staff_logins() where state='pending'")).rows;
  if(rows.length!==1)throw Error('Expected one pending request');
  return "'"+rows[0].request_id+"'";
};
for(const member of [prep,review,assist,other]){
  const req=await request(member);
  await act(member);
  await deny("select manage_staff_login('approve',"+req+")");
  await deny(`select submit_for_review(${ticket})`);
  await act(admin);
  await run("select manage_staff_login('approve',"+req+",'Office PC')");
  await deny("select manage_staff_login('approve',"+req+")");
}
await count("admin_staff_logins() where state='approved' and pc_name='Office PC'",4);
await act(client);await deny('select * from admin_staff_logins()');
await run(`reset role;insert into auth.sessions(id,user_id,user_agent) values(${ids[7]},${prep},'Desktop browser'),(${ids[8]},${prep},'Desktop browser')`);
const second=await request(prep,ids[7]);
await run("select manage_staff_login('reject',"+second+")");
await act(prep,ids[7]);await run('select staff_check_in()');
await count("workspace_access(false) a where a='rejected'",1);
const third=await request(prep,ids[8]);
await run("select manage_staff_login('approve',"+third+")");
await act(prep,ids[8]);await count('portal_tickets',1);
await run("reset role;update auth.sessions set not_after=now()-interval '1 minute' where id="+ids[8]);
await act(prep,ids[8]);await count('portal_tickets',0);
await act(admin);await count('admin_staff_logins() where request_id='+third,0);
await run('reset role;update auth.sessions set not_after=null where id='+ids[8]);
await act(admin);await run("select manage_staff_login('revoke',"+third+")");
await act(prep,ids[8]);await count('portal_tickets',0);
await count("workspace_access(false) a where a='revoked'",1);
await act(prep);await count('portal_tickets',1);
const checkBank=async allowed=>{
  await run('reset role;set role service_role');
  for(const who of [admin,prep,review,assist,client,other]){
    const {rows}=await db.query(`select read_tax_filing_bank(${who},${ticket}) is not null as ok`);
    if(rows[0].ok!==(who===allowed))throw Error('Unexpected bank permission for '+who);
  }
};
await checkBank(review);
await act(prep);
await deny(`select read_tax_filing_bank(${review},${ticket})`);
await run(`set request.headers='{"user-agent":"iPhone Mobile"}'`);
for(const who of [prep,review,assist]){
  await act(who);
  await count("workspace_access(false) a where a='desktop_required'",1);
  await count('portal_profiles',0);
  await count('portal_tickets',0);
  await count('portal_comments',0);
  await count('portal_documents',0);
  await count('organizer_calls()',0);
  await deny(`select submit_for_review(${ticket})`);
}
await act(client);await count('portal_tickets',1);
await count("workspace_access(true) a where a='client'",1);
await act(admin);await count("portal_profiles where role='client'",1);
await run(`reset request.headers;reset role;update auth.sessions set user_agent='Android' where id=${prep}`);
await act(prep);await count('portal_tickets',0);
await run(`reset role;update auth.sessions set user_agent='Desktop browser' where id=${prep}`);
await act(prep);await count('portal_tickets',1);
await count("workspace_access(true) a where a='desktop_required'",1);
await act(admin);
await count('portal_tickets',0);
await deny(`select assign_tax_experts(${ticket},${prep},${review})`);
await act(prep);
await deny(`select update_ticket_workflow(${ticket},'completed','Urgent')`);
await deny(`select assign_tax_experts(${ticket},${prep},${other})`);
await run(`insert into ticket_comments(ticket_id,author_id,body) values(${ticket},${prep},'internal');
select submit_for_review(${ticket});select submit_for_review(${ticket});
insert into storage.objects(bucket_id,name,owner_id) values('ticket-documents',${ticket}||'/file.pdf',${prep});
insert into ticket_documents(ticket_id,uploaded_by,storage_path,file_name,mime_type,size_bytes,document_type)
 values(${ticket},${prep},${ticket}||'/file.pdf','file.pdf','application/pdf',100,'Tax Draft');`);
await count('ticket_comments where review_only',3);
await count('storage.objects',0);
await act(prep,ids[8]);
for(const t of ['portal_comments','portal_documents','ticket_documents','ticket_comments','tickets','notification_reads'])await count(t,0);
await deny(`insert into ticket_comments(ticket_id,author_id,body) values(${ticket},${prep},'blocked')`);
await deny(`insert into storage.objects(bucket_id,name,owner_id) values('ticket-documents',${ticket}||'/blocked.pdf',${prep})`);
await act(other);await count('portal_tickets',0);await deny(`select assign_tax_experts(${ticket},${prep},${other})`);
await act(review);
await count("portal_tickets where submitted_for_review_at is not null and status='open'",1);
await deny(`select submit_for_review(${ticket})`);
await run(`select assign_tax_experts(${ticket},${prep},${other})`);
await checkBank(other);await act(review);
await count('portal_tickets',0);await count('portal_documents',0);await count('portal_comments',0);
await act(other);await count('portal_tickets',1);
await run(`select assign_tax_experts(${ticket},${prep},${review})`);
await act(review);
await count('ticket_comments where review_only',3);await count('storage.objects',0);await count('ticket_documents',1);
await run(`insert into ticket_comments(ticket_id,author_id,body,review_only) values(${ticket},${review},'public',true);
insert into notification_reads(activity_id) select id from ticket_comments where review_only on conflict do nothing;`);
await count('notification_reads',3);
for(const who of [admin,client,other,assist]){
await act(who);await count('ticket_comments where review_only',0);await count('storage.objects',0);await count('ticket_documents',0);await count('notification_reads',0);
await count("portal_comments where body='public'",who===client?1:0);
}
await count('tickets',0);await count('organizer_calls()',1);
await run(`select fill_organizer_gaps(${client},'{"employment":false}')`);
await deny(`select fill_organizer_gaps(${client},'{"employment":true}')`);
await deny(`select fill_organizer_gaps(${client},'{"taxId":true}')`);
await deny(`select set_staff_role(${prep},'admin')`);
await count('tax_filing_questionnaires',0);
await deny(`insert into ticket_comments(ticket_id,author_id,body) values(${ticket},${assist},'blocked')`);
await act(client);
await count("portal_comments where body='public'",1);
await run(`insert into notification_reads(activity_id) select id from portal_comments where body='public' on conflict do nothing;
insert into notification_reads(activity_id) select id from portal_comments where body='public' on conflict do nothing;`);
await count('notification_reads',1);
await act(review);
await count('notification_reads',3);
await act(admin);await run(`select set_staff_role(${other},'admin')`);await act(other);await count("tickets where status='open'",0);
await run("reset role");await count("ticket_email_events where actor_id="+prep,0);
await deny("update auth.users set email='changed@example.org' where id="+prep);
await act(review);
await run(`select update_ticket_workflow(${ticket},'completed','High')`);
await act(client);
await count("tickets where status='completed' and priority='High'",1);
await count("ticket_comments where review_only",0);
await run("reset role");
await count(`claim_support_mail(${ticket},${review}) where detail='public'`,1);
await count(`claim_support_mail(${ticket},${review})`,0);
await run(`insert into ticket_comments(ticket_id,author_id,body,email_message_id) values(${ticket},${client},'me@example.org 202-555-0101','test-inbound')`);
await count("ticket_email_events where detail like 'me@%'",0);
await count("ticket_email_events where actor_id="+review+" and detail='public'",1);
for(const who of [prep,review,assist]){
 await act(who);
 for(const query of ['email,phone from profiles','requester_email from tickets','body,email_message_id from ticket_comments','storage_path from ticket_documents','phone from organizer_calls()'])await deny('select '+query);
 await count("portal_profiles where role='client' and (phone is not null or email<>'')",0);
 await count("portal_tickets where requester_email is not null",0);
 await count("portal_comments where via_email and body='[email hidden] [phone hidden]'",who===assist?0:1);
 await count("portal_documents where storage_path is not null",0);
}
await act(admin);
await count("portal_profiles where phone='202-555-0101' and email='client@example.org'",1);
await count('portal_comments where review_only',0);
await act(client);
await count("portal_profiles where phone='202-555-0101'",1);
await act(review);
await run(`select assign_tax_experts(${ticket},${admin},null)`);
await checkBank(admin);await act(review);
await count('portal_tickets',0);
await act(admin);await count('portal_tickets',1);
await act(prep);await count('portal_tickets',0);
await run('reset role');
await deny(`update auth.users set email='client2@example.org' where id=${client}`);
await deny(`update auth.users set email='new@simplicontax.com' where id=${prep}`);
await act(admin);
await run(edit(client,customer,'new@example.org','New name',''));
await count("portal_profiles where full_name='Customer' and email='client@example.org'",1);
await run('reset role');
await deny(`update auth.users set email='wrong@example.org' where id=${client}`);
await run(`update auth.users set email='new@example.org' where id=${client}`);
await count("tax_organizer_signups where email='new@example.org'",1);
await count('pending_profile_edits',0);
await act(admin);
await count("portal_profiles where full_name='New name' and email='new@example.org' and phone=''",1);
await count("portal_tickets where requester_name='New name' and requester_email='new@example.org'",1);
await run(edit(prep,'prep@simplicontax.com','changed@simplicontax.com','Updated preparer'));
await run(`reset role; update auth.users set email='changed@simplicontax.com' where id=${prep}`);
await act(prep);
await count("portal_profiles where full_name='Updated preparer' and email='changed@simplicontax.com' and staff_role='preparer'",1);
const openCall = `select open_organizer_for_call(${client}) as answers`;
const saveCall = (patch,original={}) => `select save_organizer_answers(${client},'${JSON.stringify(patch)}','${JSON.stringify(original)}')`;
for(const who of [prep,review,admin,client]){
  await act(who);
  await deny(openCall);
  await count('organizer_queue()',0);
  await count('organizer_assignment_count() n where n=0',1);
  await deny('select assign_pending_organizers()');
  await deny('select * from organizer_assignments');
  await deny(saveCall({state_refund:true}));
}
await run(`reset role; update profiles set role='team',staff_role='assistant' where id=${other}`);
await act(other);await count("workspace_access(false) a where a='revoked'",1);
await run(`reset role; delete from auth.sessions where id=${other}; insert into auth.sessions(id,user_id,user_agent) values(${other},${other},'Desktop browser')`);
const fresh=await request(other);
await run("select manage_staff_login('approve',"+fresh+")");
await act(other);
await count('organizer_calls()',1);
await count('organizer_queue() where not assigned_to_me and owner_name is not null',1);
await count('organizer_assignment_count() n where n=0',1);
await deny(saveCall({employment:true},{employment:false}));
await run(openCall);
await act(assist);
await count('organizer_calls() where mine',1);
await count('organizer_queue() where assigned_to_me and current_level=1',1);
await count('organizer_assignment_count() n where n=1',1);
await deny('select * from organizer_assignments');
await run("begin");
await act(client);
await run(`select save_tax_filing_answers(${client},1,(select jsonb_object_agg(k,false) from unnest(filing_keys(1)) k),true);
  select save_tax_filing_answers(${client},2,'{"state_refund":true}',false);`);
await act(assist);
await count('organizer_queue() where assigned_to_me and current_level=2 and cardinality(missing)>0',1);
await run('rollback');
await deny(saveCall({bank_method:true}));
await deny(saveCall({occupation:'new job'}));
await deny(saveCall({state_refund:'yes'}));
await run(saveCall({employment:true,state_refund:false},{employment:false}));
await deny(saveCall({employment:false},{employment:false}));
const answers=(await db.query(openCall)).rows[0].answers;
if(JSON.stringify(Object.keys(answers).sort())!=='["employment","state_refund"]'||answers.employment!==true||answers.state_refund!==false)throw Error('Unexpected organizer response');
await act(client);
await run(`select save_tax_filing_answers(${client},1,'{"property":true}',false)`);
await act(assist);
await deny(saveCall({property:false}));
await run(saveCall({rental:false}));
await run(`select release_organizer_call(${client})`);
await deny(saveCall({foreign_activity:true}));
await act(other);
await run(openCall);
await run(`select save_organizer_answers(${client},(select jsonb_object_agg(k,false) from unnest(filing_keys(1)||filing_keys(2)) k where k not in ('employment','state_refund','rental','property')),'{}')`);
await count('organizer_calls() where mine and cardinality(missing)=0',1);
await act(assist);
await count('organizer_calls() where not mine and cardinality(missing)=0',1);
await count('organizer_queue() where assigned_to_me and current_level=3',1);
await run(openCall);
await act(client);
await count("tax_filing_questionnaires where level_one_answers->>'property'='true' and level_two_completed_at is not null and level_one_completed_at is not null and submitted_at is null",1);
await run(`reset role; update tax_filing_questionnaires set submitted_at=now() where client_id=${client}`);
await count('organizer_assignments',0);
await count(`organizer_call_log where assistant_id=${assist} and fields @> array['employment','state_refund']`,1);
await act(other);
await count('organizer_calls()',0);
await deny(openCall);
await deny(saveCall({rental:true},{rental:false}));
await act(admin);
await count('lead_assistants()',2);
const importBatch=`select import_leads(${assist},'[{"full_name":"Local Prospect","phone":"+12025550125","email":"prospect@example.test"}]')`;
await run(importBatch);
await run(importBatch);
await count('list_leads()',1);
await deny(`select import_leads(${prep},'[]')`);
const leadId="'"+(await db.query('select id from list_leads()')).rows[0].id+"'";
const recordCall=`select log_lead_call(${leadId},0,'Call Answered','Follow up',null,now(),'Call later')`;
for(const who of [client,prep,review,other]){
  await act(who);await count('list_leads()',0);await deny(recordCall);await deny(importBatch);
}
await act(assist);
await count('list_leads() where email is null',1);
await deny(`select assign_leads(array[${leadId}::uuid],${other})`);
await deny(`select log_lead_call(${leadId},0,'Call Answered','Other',null,null,null)`);
await deny(`select log_lead_call(${leadId},0,'Wrong Number','Follow up',null,now(),null)`);
await deny(`select log_lead_call(${leadId},0,'Call Answered','Follow up',null,null,null)`);
await run(recordCall);
await deny(recordCall);
await act(admin);
await count(`list_leads(${leadId}) where history->0->>'comment'='Call later'`,1);
await run(`select assign_leads(array[${leadId}::uuid],${other})`);
await act(assist);await count('list_leads()',0);
await act(other);await count(`list_leads(${leadId}) where jsonb_array_length(history)=2`,1);
await run(`select log_lead_call(${leadId},2,'Call Answered','Not interested',null,now(),'Declined')`);
await count("list_leads() where outcome='Not interested' and follow_up is null",1);
await run(`select log_lead_call(${leadId},3,'Scheduled','Follow up',null,now()+interval '1 day','Check back')`);
await count("list_leads() where outcome='Follow up' and follow_up>now()",1);
let revision=4;
for(const response of ['Line Busy','Voice Mail','Switched Off']){
  await deny(`select log_lead_call(${leadId},${revision},'${response}',null,null,null,null)`);
  await run(`select log_lead_call(${leadId},${revision++},'${response}',null,null,now(),null)`);
  await count('list_leads() where follow_up is not null',1);
}
await deny(`select log_lead_call(${leadId},${revision},'Wrong Number',null,null,now(),null)`);
await run(`select log_lead_call(${leadId},${revision++},'Wrong Number',null,null,null,null)`);
await count("list_leads() where response='Wrong Number' and follow_up is null",1);
await run(`select log_lead_call(${leadId},${revision++},'Call Answered','Other','Will check',now(),null)`);
await run(`select log_lead_call(${leadId},${revision},'Call Answered','Questionnaire filled',null,now(),null)`);
await count(`list_leads(${leadId}) where follow_up is null and history->0->>'follow_up' is not null`,1);
await act(admin);
const plan=(a,b)=>JSON.stringify([{assistant:assist.slice(1,-1),count:a},{assistant:other.slice(1,-1),count:b}]);
const splitBatch=JSON.stringify([1,2,3].map(i=>({full_name:'Test '+i,phone:'+1202555013'+i})));
const distribute=(a,b)=>`select distribute_leads('${plan(a,b)}','${splitBatch}',null)`;
await deny(distribute(1,1));
await deny(distribute(3,1));
await deny(distribute(0,3));
await count('list_leads()',1);
await run(distribute(2,1));
await deny(distribute(2,1));
await count('list_leads()',4);
await count(`list_leads() where assistant_id=${assist}`,2);
await run(`select distribute_leads('${plan(1,2)}',null,array(select id from list_leads() where full_name like 'Test %' order by full_name))`);
await count(`list_leads() where assistant_id=${assist}`,1);
await act(assist);await deny(distribute(1,2));
await run(`reset role; update tax_filing_questionnaires set ticket_id=${ticket} where client_id=${client};
update tax_organizer_signups set answers=answers||'{"visaStatus":"F1","encryptedTaxId":"hidden","mailingAddress":"hidden"}'::jsonb where user_id=${client}`);
for(const who of [admin,client,assist,other,prep,review]){
  await act(who);
  const details=(await db.query(`select ticket_client_details(${ticket}) as details`)).rows[0].details;
  if([admin,client].includes(who)){
    if(details?.visa!=='F1'||details.answers.employment!==true||/email|phone|address|encrypted|hidden|bank/i.test(JSON.stringify(details)))throw Error('Ticket details mismatch');
  }else if(details)throw Error('Unassigned ticket details leaked');
}
// Only a third or subsequent attempt on an assigned, open lead may end follow-ups.
for(const who of [client,prep,review,other,assist]){
  await act(who);await deny('select admin_work_reports()');
}
const pendingLead=(await db.query('select id,revision from list_leads() where response is null limit 1')).rows[0];
const pendingId="'"+pendingLead.id+"'";
let attemptRev=pendingLead.revision;
const archiveCall=(response='Voice Mail',version=attemptRev)=>`select archive_unanswered_lead(${pendingId},${version},'${response}','No reply')`;
for(let i=0;i<2;i++){
  await deny(archiveCall());
  await run(`select log_lead_call(${pendingId},${attemptRev++},'Voice Mail',null,null,now()+interval '1 day',null)`);
}
for(const who of [client,prep,review,other,admin]){
  await act(who);await deny(archiveCall());
}
await act(assist);
await deny(archiveCall('Call Answered'));await deny(archiveCall('Voice Mail',attemptRev-1));
await run(archiveCall());await deny(archiveCall());
await count(`list_leads(${pendingId}) where outcome='Unanswered' and follow_up is null and history->0->>'outcome'='Unanswered'`,1);
await act(admin);
const summary=(await db.query('select admin_work_reports() as data')).rows[0].data;
const totalRows=groups=>groups.reduce((total,row)=>total+row.total,0);
if(totalRows(summary.leads)!==4||totalRows(summary.tickets)<1||!summary.leads.some(row=>row.stage==='Unanswered')||
   !summary.leads.some(row=>row.stage==='Questionnaire filled')||/email|phone|comment|requester|subject|assistant_id|assigned_to/i.test(JSON.stringify(summary)))throw Error('Report totals or privacy mismatch');
const futureReport=(await db.query("select admin_work_reports(now()+interval '1 day',null) as data")).rows[0].data;
if(futureReport.leads.length||futureReport.tickets.length)throw Error('Report date filter mismatch');
await deny('select admin_work_reports(now(),now())');
await act(admin);await run("select manage_staff_login('revoke_all')");
await count('admin_staff_logins()',0);
for(const member of [prep,review,assist,other]){
  await act(member);await count("workspace_access(false) a where a='revoked'",1);
  await count('portal_profiles',0);await count('portal_tickets',0);
}
console.log('PASS');
} finally {
  await db.close();
}
