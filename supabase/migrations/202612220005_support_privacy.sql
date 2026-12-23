-- Raw contacts, message headers and unredacted text are service-only columns.
-- Keep the IDs used by RLS, realtime and insert ... returning id readable.
revoke select on public.profiles,public.tickets,public.ticket_comments,public.ticket_documents from authenticated,anon,public;
grant select(id,role,staff_role,active,frozen_at,removed_at,created_at,updated_at) on public.profiles to authenticated;
grant select(id,ticket_number,requester_id,assigned_to,reviewer_id,status,priority,country,tax_year,updated_at,created_at,closed_at) on public.tickets to authenticated;
grant select(id,ticket_id,author_id,is_system,review_only,created_at) on public.ticket_comments to authenticated;
grant select(id,ticket_id,uploaded_by,document_type,size_bytes,review_only,created_at) on public.ticket_documents to authenticated;
revoke insert on public.ticket_comments from authenticated;
grant insert(ticket_id,author_id,body,is_system,review_only) on public.ticket_comments to authenticated;

create function public.staff_text(value text) returns text language sql immutable strict set search_path='' as $$
 select regexp_replace(regexp_replace(value,'[^[:space:]<>@]+@[^[:space:]<>@]+','[email hidden]','g'),
 '(^|[^[:alnum:]-])(\+?[0-9(][0-9() .-]{5,}[0-9])','\1[phone hidden]','g')
$$;

-- These owner-executed barrier views explicitly enforce participant scope before
-- returning any data. Never grant an unfiltered owner view to portal users.
create view public.portal_tickets with (security_barrier=true) as
 select id,ticket_number,requester_id,assigned_to,reviewer_id,status,priority,country,tax_year,updated_at,
 case when public.is_admin() then requester_email end requester_email,
 case when public.current_app_role()='team' then public.staff_text(requester_name) else requester_name end requester_name,
 case when public.current_app_role()='team' then public.staff_text(subject) else subject end subject,
 case when public.current_app_role()='team' then public.staff_text(description) else description end description
 from public.tickets where public.is_admin()
 or (requester_id=auth.uid() and public.current_app_role()='client')
 or (assigned_to=auth.uid() and public.my_staff_role()='preparer')
 or (reviewer_id=auth.uid() and public.my_staff_role()='reviewer');

create view public.portal_profiles with (security_barrier=true) as
 select id,role,staff_role,active,frozen_at,removed_at,
 case when public.is_admin() or id=auth.uid() then email else '' end email,
 case when public.is_admin() or id=auth.uid() then coalesce(nullif(phone,''),
   (select nullif(concat_ws(' ',s.answers->>'countryCode',s.answers->>'phone'),'')
    from public.tax_organizer_signups s where s.user_id=p.id)) end phone,
 case when public.is_admin() or id=auth.uid() then job_title end job_title,
 case when public.is_admin() or id=auth.uid() then full_name else public.staff_text(full_name) end full_name
 from public.profiles p where public.is_admin() or id=auth.uid()
 or exists(select from public.portal_tickets t where p.id in (t.requester_id,t.assigned_to,t.reviewer_id));

create view public.portal_comments with (security_barrier=true) as
 select c.id,c.ticket_id,c.author_id,c.review_only,c.is_system,c.created_at,c.email_message_id is not null as via_email,
 case when public.current_app_role()='team' then public.staff_text(c.body) else c.body end body,
 (select coalesce(jsonb_agg(jsonb_build_object('activity_id',r.activity_id)),'[]'::jsonb)
  from public.notification_reads r where r.activity_id=c.id and r.user_id=auth.uid()) notification_reads
 from public.ticket_comments c join public.portal_tickets t on t.id=c.ticket_id
 where not c.review_only or c.author_id=auth.uid() or (t.reviewer_id=auth.uid() and public.my_staff_role()='reviewer');

create view public.portal_documents with (security_barrier=true) as
 select d.id,d.ticket_id,d.uploaded_by,d.document_type,d.size_bytes,d.review_only,d.created_at,
 case when public.current_app_role()='team' then public.staff_text(d.file_name) else d.file_name end file_name,
 case when public.current_app_role()='team' then null else d.storage_path end storage_path
 from public.ticket_documents d join public.portal_tickets t on t.id=d.ticket_id
 where not d.review_only or d.uploaded_by=auth.uid() or (t.reviewer_id=auth.uid() and public.my_staff_role()='reviewer');

revoke all on public.portal_profiles, public.portal_tickets, public.portal_comments, public.portal_documents from public,anon,authenticated;
grant select on public.portal_profiles, public.portal_tickets, public.portal_comments, public.portal_documents to authenticated;
alter policy visible_files on storage.objects using (
 bucket_id='ticket-documents' and exists(select from public.portal_documents d where d.storage_path=storage.objects.name));

alter policy "Clients and admin delete ticket files" on storage.objects using (
 bucket_id='ticket-documents' and exists (
 select from public.portal_documents d join public.tickets t on t.id=d.ticket_id
 where d.storage_path=storage.objects.name and
 (public.is_admin() or (public.current_app_role()='client' and d.uploaded_by=auth.uid() and t.requester_id=auth.uid()))));

create or replace function public.log_new_ticket()
returns trigger language plpgsql security definer set search_path='' as $$
begin
 insert into public.ticket_comments(ticket_id,author_id,body,is_system)
 values(new.id,coalesce(auth.uid(),new.requester_id),'Request routed to the support team.',true);
 return new;
end $$;

-- Inbound messages must not be sent back to the sender on a later portal action.
drop trigger enqueue_ticket_email_event_on_activity on public.ticket_comments;
create trigger enqueue_ticket_email_event_on_activity after insert on public.ticket_comments
 for each row when (not new.review_only and new.email_message_id is null) execute function public.enqueue_ticket_email_event();

drop function public.organizer_calls();
create function public.organizer_calls() returns table(client_id uuid, full_name text, missing text[])
 language sql stable security definer set search_path='' as $$
 select p.id,public.staff_text(p.full_name),m.keys
 from public.tax_filing_questionnaires q join public.profiles p on p.id=q.client_id
 join public.tax_organizer_signups s on s.user_id=p.id
 cross join lateral (select array(select k from unnest(public.filing_keys(1)||public.filing_keys(2)) k
 where not ((q.level_one_answers||q.level_two_answers) ? k)) as keys) m
 where public.my_staff_role()='assistant' and q.submitted_at is null and p.role='client' and p.active and p.removed_at is null and cardinality(m.keys)>0
 order by q.updated_at
$$;
revoke execute on function public.organizer_calls() from public,anon;
grant execute on function public.organizer_calls() to authenticated;

-- Lease pending events so simultaneous sends and background retries do not overlap.
alter table public.ticket_email_events add column leased_until timestamptz;
create function public.claim_support_mail(target uuid, actor uuid)
returns setof public.ticket_email_events language sql set search_path='' as $$
 update public.ticket_email_events e set leased_until=now()+interval '3 minutes'
 where e.id in (
  select q.id from public.ticket_email_events q join public.ticket_comments c on c.id=q.activity_id
  where q.ticket_id=target and q.actor_id=actor and q.processed_at is null
   and q.created_at>now()-interval '1 day'
   and (q.leased_until is null or q.leased_until<now())
   and not c.review_only and c.email_message_id is null
  order by q.created_at limit 20 for update of q skip locked
 ) returning e.*
$$;
revoke execute on function public.claim_support_mail(uuid,uuid) from public,anon,authenticated;
grant execute on function public.claim_support_mail(uuid,uuid) to service_role;
