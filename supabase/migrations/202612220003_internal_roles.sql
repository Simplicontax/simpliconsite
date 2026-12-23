-- Keep the existing client/team/admin identity and specialize internal team access.
alter table public.profiles add column staff_role text;
update public.profiles set staff_role='preparer' where role='team';
alter table public.profiles add constraint valid_staff_role check (
 (role='team' and staff_role is not null and staff_role in ('preparer','reviewer','assistant'))
 or (role<>'team' and staff_role is null));
alter table public.team_invites add column access_role text;
alter table public.tickets add column reviewer_id uuid references public.profiles(id);
create index tickets_reviewer on public.tickets(reviewer_id);

create function public.guard_internal_email() returns trigger language plpgsql security definer set search_path='' as $$
begin
 if tg_table_schema='auth' then
   if exists(select from public.profiles where id=new.id and role<>'client') then
     if new.email is null or new.email !~* '^[^@[:space:]]+@simplicontax[.]com$' then raise exception 'Use a Simplicon work email'; end if;
     update public.profiles set email=lower(new.email) where id=new.id;
   end if;
 elsif new.role<>'client' and (new.email !~* '^[^@[:space:]]+@simplicontax[.]com$'
   or not exists(select from auth.users where id=new.id and lower(email)=lower(new.email))) then
   raise exception 'Use a matching Simplicon work email';
 end if;
 return new;
end $$;
create trigger staff_email before insert or update of email,role,staff_role on public.profiles
 for each row execute function public.guard_internal_email();
create trigger staff_auth_email after update of email on auth.users
 for each row when (old.email is distinct from new.email) execute function public.guard_internal_email();

create or replace function public.is_admin() returns boolean language sql stable security definer set search_path='' as $$
 select exists(select from public.profiles where id=auth.uid() and active and removed_at is null and role='admin')
$$;
create function public.my_staff_role() returns text language sql stable security definer set search_path='' as $$
 select staff_role from public.profiles where id=auth.uid() and active and removed_at is null and role='team'
$$;
create table public.staff_role_history (
 id uuid primary key default gen_random_uuid(), member_id uuid not null, changed_by uuid not null,
 old_role text not null, new_role text not null, changed_at timestamptz default now());
alter table public.staff_role_history enable row level security;
revoke all on public.staff_role_history from public,anon,authenticated;
create function public.set_staff_role(member uuid, access_role text) returns void language plpgsql security definer set search_path='' as $$
declare target public.profiles;
begin
 if not public.is_admin() or member=auth.uid() or access_role is null or access_role not in ('admin','assistant','preparer','reviewer') then raise exception 'Role change denied'; end if;
 select * into target from public.profiles where id=member and role<>'client' and active and removed_at is null and lower(email)<>'info@simplicontax.com' for update;
 if not found then raise exception 'Choose an active internal member'; end if;
 if access_role=coalesce(target.staff_role,target.role::text) then return; end if;
 update public.profiles set role=case when access_role='admin' then 'admin' else 'team' end::public.app_role,
   staff_role=nullif(access_role,'admin') where id=member;
 update public.tickets set assigned_to=auth.uid(), reviewer_id=null where assigned_to=member or reviewer_id=member;
 insert into public.staff_role_history(member_id,changed_by,old_role,new_role) values(member,auth.uid(),coalesce(target.staff_role,target.role::text),access_role);
end $$;

drop policy "Team read assigned requests" on public.tickets;
drop policy "Team update assigned requests" on public.tickets;
drop policy "Clients read own requests" on public.tickets;
create policy participant_tickets on public.tickets for select to authenticated using (
 (requester_id=auth.uid() and public.current_app_role()='client')
 or (assigned_to=auth.uid() and public.my_staff_role()='preparer')
 or (reviewer_id=auth.uid() and public.my_staff_role()='reviewer'));
drop policy "Profiles readable by authenticated users" on public.profiles;
create policy participant_profiles on public.profiles for select to authenticated using (
 id=auth.uid() or exists(select from public.tickets t where profiles.id in (t.requester_id,t.assigned_to,t.reviewer_id)));
create function public.assign_tax_experts(p_ticket_id uuid,p_assignee_id uuid,p_reviewer_id uuid) returns void
 language plpgsql security definer set search_path='' as $$
begin
 if not public.is_admin() then raise exception 'Administrator access required'; end if;
 perform 1 from public.profiles where id=p_assignee_id and staff_role='preparer' and active and removed_at is null for share;
 if not found then raise exception 'Choose an active preparer'; end if;
 perform 1 from public.profiles where id=p_reviewer_id and staff_role='reviewer' and active and removed_at is null for share;
 if not found then raise exception 'Choose an active reviewer'; end if;
 update public.tickets set assigned_to=p_assignee_id,reviewer_id=p_reviewer_id,
 status=case when status='new' then 'open' else status end where id=p_ticket_id;
 if not found then raise exception 'Ticket not found'; end if;
 insert into public.ticket_comments(ticket_id,author_id,body,is_system) values(p_ticket_id,auth.uid(),'A preparer and reviewer have been assigned.',true);
end $$;
revoke execute on function public.assign_ticket(uuid,uuid) from authenticated, public;
alter table public.ticket_comments add column review_only boolean not null default false;
alter table public.ticket_documents add column review_only boolean not null default false;
create function public.set_ticket_visibility() returns trigger language plpgsql security definer set search_path='' as $$
declare actor uuid; staff text;
begin
 if tg_table_name='ticket_comments' then actor=new.author_id; else actor=new.uploaded_by; end if;
 select staff_role into staff from public.profiles where id=actor and active and removed_at is null;
 if not found or staff='assistant' then raise exception 'Ticket access denied'; end if;
 if staff in ('preparer','reviewer') and not exists(select from public.tickets t where t.id=new.ticket_id and
  ((staff='preparer' and t.assigned_to=actor and exists(select from public.profiles r where r.id=t.reviewer_id and r.staff_role='reviewer' and r.active))
   or (staff='reviewer' and t.reviewer_id=actor))) then raise exception 'Ask an admin to assign both tax experts'; end if;
 new.review_only=coalesce(staff='preparer',false);
 return new;
end $$;
create trigger comment_audience before insert on public.ticket_comments for each row execute function public.set_ticket_visibility();
create trigger document_audience before insert on public.ticket_documents for each row execute function public.set_ticket_visibility();
drop policy "Ticket participants read comments" on public.ticket_comments;
drop policy "Ticket participants add comments" on public.ticket_comments;
create policy visible_activity on public.ticket_comments for select to authenticated using (
 exists(select from public.tickets t where t.id=ticket_id and (not review_only or author_id=auth.uid() or (t.reviewer_id=auth.uid() and public.my_staff_role()='reviewer'))));
create policy post_activity on public.ticket_comments for insert to authenticated with check (
 author_id=auth.uid() and not is_system and exists(select from public.tickets t where t.id=ticket_id));
drop policy "Ticket participants read document metadata" on public.ticket_documents;
create policy visible_documents on public.ticket_documents for select to authenticated using (
 exists(select from public.tickets t where t.id=ticket_id and (not review_only or uploaded_by=auth.uid() or (t.reviewer_id=auth.uid() and public.my_staff_role()='reviewer'))));
drop policy "Ticket participants read files" on storage.objects;
create policy visible_files on storage.objects for select to authenticated using (
 bucket_id='ticket-documents' and exists(select from public.ticket_documents d where d.storage_path=storage.objects.name));
create function public.owns_ticket_upload(path text) returns boolean language sql stable security definer set search_path='' as $$
 select exists(select from storage.objects where bucket_id='ticket-documents' and name=path and owner_id=auth.uid()::text)
$$;
create policy own_upload_metadata on public.ticket_documents as restrictive for insert to authenticated with check (
 split_part(storage_path,'/',1)=ticket_id::text and public.owns_ticket_upload(storage_path));

-- Internal proposals stay out of the shared status and outbound mail queue.
drop trigger enqueue_ticket_email_event_on_activity on public.ticket_comments;
create trigger enqueue_ticket_email_event_on_activity after insert on public.ticket_comments
 for each row when (not new.review_only) execute function public.enqueue_ticket_email_event();
create or replace function public.update_ticket_workflow(p_ticket_id uuid,p_status public.ticket_status,p_priority text)
 returns void language plpgsql security definer set search_path='' as $$
declare t public.tickets; msg text;
begin
 select * into t from public.tickets where id=p_ticket_id for update;
 if not found or p_priority not in ('Low','Normal','High','Urgent') then raise exception 'Invalid request'; end if;
 if public.my_staff_role()='preparer' and t.assigned_to=auth.uid() then
   msg='Proposed status: '||replace(p_status::text,'_',' ')||'. Priority: '||p_priority;
 elsif public.is_admin() or (public.my_staff_role()='reviewer' and t.reviewer_id=auth.uid()) then
   update public.tickets set status=p_status,priority=p_priority,closed_at=case when p_status::text in ('completed','complete') then coalesce(closed_at,now()) end where id=t.id;
   msg='Team changed status from '||replace(t.status::text,'_',' ')||' to '||replace(p_status::text,'_',' ')||'. Priority: '||p_priority;
 else raise exception 'Workflow access denied'; end if;
 insert into public.ticket_comments(ticket_id,author_id,body,is_system) values(t.id,auth.uid(),msg,true);
end $$;

create table public.notification_reads (
 user_id uuid references public.profiles(id) on delete cascade default auth.uid(),
 activity_id uuid references public.ticket_comments(id) on delete cascade,
 read_at timestamptz not null default now(),primary key(user_id,activity_id));
alter table public.notification_reads enable row level security;
revoke all on public.notification_reads from public,anon,authenticated;
grant select,insert on public.notification_reads to authenticated;
create policy own_receipts on public.notification_reads for select to authenticated using(user_id=auth.uid());
create policy read_visible_activity on public.notification_reads for insert to authenticated with check(
 user_id=auth.uid() and exists(select from public.ticket_comments c where c.id=activity_id));
alter publication supabase_realtime add table public.notification_reads;

create function public.filing_keys(lvl integer) returns text[] language sql immutable set search_path='' as $$
 select case lvl when 1 then array['employment','capital_gains','property','rental','self_employment','interest_dividends','retirement','digital_assets','foreign_activity','dependents']
 when 2 then array['unemployment','state_refund','disability_benefits','gambling','cancelled_debt','estimated_payments'] end
$$;
create function public.organizer_calls() returns table(client_id uuid, full_name text, phone text, missing text[])
 language sql stable security definer set search_path='' as $$
 select p.id,p.full_name,coalesce(nullif(concat_ws(' ',s.answers->>'countryCode',s.answers->>'phone'),''),p.phone),m.keys
 from public.tax_filing_questionnaires q join public.profiles p on p.id=q.client_id
 join public.tax_organizer_signups s on s.user_id=p.id
 cross join lateral (select array(select k from unnest(public.filing_keys(1)||public.filing_keys(2)) k
 where not ((q.level_one_answers||q.level_two_answers) ? k)) as keys) m
 where public.my_staff_role()='assistant' and q.submitted_at is null and p.role='client' and p.active and p.removed_at is null and cardinality(m.keys)>0
 order by q.updated_at
$$;
create table public.organizer_call_log(client_id uuid, assistant_id uuid, fields text[], recorded_at timestamptz default now());
alter table public.organizer_call_log enable row level security;
revoke all on public.organizer_call_log from public,anon,authenticated;
create function public.fill_organizer_gaps(client uuid, answers jsonb) returns void language plpgsql security definer set search_path='' as $$
declare q public.tax_filing_questionnaires; a jsonb; b jsonb;
begin
 if public.my_staff_role() is distinct from 'assistant' or jsonb_typeof(answers) is distinct from 'object' or answers='{}'
  or not exists(select from public.profiles where id=client and active and role='client' and removed_at is null)
 then raise exception 'Access denied'; end if;
 select * into q from public.tax_filing_questionnaires where client_id=client and submitted_at is null for update;
 if not found or exists(select from jsonb_each(answers) where jsonb_typeof(value)<>'boolean'
  or not(key=any(public.filing_keys(1)||public.filing_keys(2))) or (q.level_one_answers||q.level_two_answers) ? key)
 then raise exception 'Answers have changed. Refresh and try again.'; end if;
 select q.level_one_answers||coalesce(jsonb_object_agg(key,value) filter(where key=any(public.filing_keys(1))),'{}'),
 q.level_two_answers||coalesce(jsonb_object_agg(key,value) filter(where key=any(public.filing_keys(2))),'{}') into a,b from jsonb_each(answers);
 update public.tax_filing_questionnaires set level_one_answers=a,level_two_answers=b,updated_at=now(),
 level_one_completed_at=case when a ?& public.filing_keys(1) then coalesce(level_one_completed_at,now()) end,
 level_two_completed_at=case when a ?& public.filing_keys(1) and b ?& public.filing_keys(2) then coalesce(level_two_completed_at,now()) end
 where client_id=client;
 insert into public.organizer_call_log values(client,auth.uid(),array(select jsonb_object_keys(answers)),now());
end $$;
create or replace function public.read_tax_filing_bank(p_staff_id uuid, p_ticket_id uuid)
returns jsonb language sql stable security definer set search_path = ''
as $$
  select jsonb_build_object(
    'client_id', questionnaire.client_id,
    'bank_method', questionnaire.bank_method,
    'encrypted_details', bank.encrypted_details
  )
  from public.profiles staff
  join public.tickets ticket on ticket.id = p_ticket_id
  left join public.tax_filing_questionnaires questionnaire
    on questionnaire.ticket_id = ticket.id and questionnaire.client_id = ticket.requester_id
  left join public.tax_filing_bank_details bank on bank.client_id = questionnaire.client_id
  where staff.id = p_staff_id and staff.active and staff.removed_at is null
    and ((staff.role = 'admin')
      or (staff.staff_role='preparer' and ticket.assigned_to=staff.id) or (staff.staff_role='reviewer' and ticket.reviewer_id=staff.id))
$$;
revoke execute on function public.set_staff_role(uuid,text) from public,anon;
grant execute on function public.set_staff_role(uuid,text) to authenticated;
revoke execute on function public.assign_tax_experts(uuid,uuid,uuid) from public,anon;
grant execute on function public.assign_tax_experts(uuid,uuid,uuid) to authenticated;
revoke execute on function public.organizer_calls() from public,anon;
grant execute on function public.organizer_calls() to authenticated;
revoke execute on function public.fill_organizer_gaps(uuid,jsonb) from public,anon;
grant execute on function public.fill_organizer_gaps(uuid,jsonb) to authenticated;
revoke execute on function public.my_staff_role() from public,anon;
grant execute on function public.my_staff_role() to authenticated;
revoke execute on function public.owns_ticket_upload(text) from public,anon;
grant execute on function public.owns_ticket_upload(text) to authenticated;

create policy no_client_reviewer_assignment on public.tickets as restrictive for insert to authenticated
 with check (reviewer_id is null);
create policy restrict_assistant_templates on public.tax_organizer_templates as restrictive for select to authenticated
 using (public.my_staff_role() is distinct from 'assistant');
create policy restrict_assistant_files on storage.objects as restrictive for select to authenticated
 using (bucket_id<>'tax-organizers' or public.my_staff_role() is distinct from 'assistant');
