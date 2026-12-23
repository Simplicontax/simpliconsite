import {PGlite} from '@electric-sql/pglite';
import fs from 'node:fs';
// Local in-memory smoke test. Requires @electric-sql/pglite. Run from the repository root.
const db=new PGlite();const run=s=>db.exec(s);
try{
await run(`create role anon;create role authenticated;create role service_role bypassrls;create schema auth; create schema storage;create publication supabase_realtime;
create table auth.sessions(id uuid primary key,user_id uuid,user_agent text);
create function auth.jwt() returns jsonb language sql stable as $$select jsonb_build_object('session_id',current_setting('app.uid',true))$$;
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
const act=async id=>run('reset role; set role authenticated; set app.uid='+id);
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
console.log('PASS');
} finally {
  await db.close();
}
