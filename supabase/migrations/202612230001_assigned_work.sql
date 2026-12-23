-- A ticket belongs to its intake admin until it is handed to a tax team.
drop policy "Admin manages all requests" on public.tickets;
create policy assigned_admin on public.tickets for select to authenticated
 using (public.is_admin() and assigned_to=auth.uid());
create policy admin_intake on public.tickets for insert to authenticated
 with check (public.is_admin() and assigned_to=auth.uid() and reviewer_id is null);
revoke update,delete on public.tickets from authenticated;
create or replace function public.route_new_ticket_to_admin() returns trigger
language plpgsql security definer set search_path='' as $$
begin
 new.reviewer_id=null;
 new.submitted_for_review_at=null;
 select id into new.assigned_to from public.profiles where role='admin' and active and removed_at is null
 order by (id=auth.uid()) desc nulls last,(lower(email)='info@simplicontax.com') desc,created_at,id limit 1;
 if new.assigned_to is null then raise exception 'No active intake administrator';end if;
 return new;
end $$;
alter table public.tickets add column submitted_for_review_at timestamptz;
alter policy "Admin deletes document metadata" on public.ticket_documents using
 (public.is_admin() and exists(select from public.tickets t where t.id=ticket_id));
create or replace view public.portal_tickets with (security_barrier=true) as
 select id,ticket_number,requester_id,assigned_to,reviewer_id,status,priority,country,tax_year,updated_at,
 case when public.is_admin() then requester_email end requester_email,
 case when public.current_app_role()='team' then public.staff_text(requester_name) else requester_name end requester_name,
 case when public.current_app_role()='team' then public.staff_text(subject) else subject end subject,
 case when public.current_app_role()='team' then public.staff_text(description) else description end description,
 case when public.my_staff_role() in ('preparer','reviewer') then submitted_for_review_at end submitted_for_review_at
 from public.tickets where (public.is_admin() and assigned_to=auth.uid())
 or (requester_id=auth.uid() and public.current_app_role()='client')
 or (assigned_to=auth.uid() and public.my_staff_role()='preparer')
 or (reviewer_id=auth.uid() and public.my_staff_role()='reviewer');

create or replace view public.portal_profiles with (security_barrier=true) as
 select id,role,staff_role,active,frozen_at,removed_at,
 case when public.is_admin() or id=auth.uid() then email else '' end email,
 case when public.is_admin() or id=auth.uid() then coalesce(nullif(phone,''),
   (select nullif(concat_ws(' ',s.answers->>'countryCode',s.answers->>'phone'),'')
    from public.tax_organizer_signups s where s.user_id=p.id)) end phone,
 case when public.is_admin() or id=auth.uid() then job_title end job_title,
 case when public.is_admin() or id=auth.uid() then full_name else public.staff_text(full_name) end full_name
 from public.profiles p where public.is_admin() or id=auth.uid()
 or ((public.my_staff_role()='reviewer') and p.active and p.removed_at is null and (p.staff_role in ('reviewer','preparer') or p.role='admin'))
 or exists(select from public.portal_tickets t where p.id in (t.requester_id,t.assigned_to,t.reviewer_id));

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
    and ((staff.role = 'admin' and ticket.assigned_to=staff.id)
      or (staff.staff_role='preparer' and ticket.assigned_to=staff.id) or (staff.staff_role='reviewer' and ticket.reviewer_id=staff.id))
$$;

create table public.ticket_assignment_history(
 ticket_id uuid references public.tickets on delete cascade, changed_by uuid,
 previous_owner uuid, previous_reviewer uuid, new_owner uuid, new_reviewer uuid,
 changed_at timestamptz default now());
alter table public.ticket_assignment_history enable row level security;
revoke all on public.ticket_assignment_history from anon,authenticated,public;

create function public.track_ticket_assignment() returns trigger language plpgsql security definer set search_path='' as $$
begin
 if (old.assigned_to,old.reviewer_id) is distinct from (new.assigned_to,new.reviewer_id) then
  insert into public.ticket_assignment_history(ticket_id,changed_by,previous_owner,previous_reviewer,new_owner,new_reviewer)
  values(old.id,auth.uid(),old.assigned_to,old.reviewer_id,new.assigned_to,new.reviewer_id);
  if old.assigned_to is distinct from new.assigned_to then new.submitted_for_review_at=null;end if;
 end if;
 return new;
end $$;
create trigger track_ticket_assignment before update of assigned_to,reviewer_id on public.tickets
 for each row execute function public.track_ticket_assignment();

create or replace function public.assign_tax_experts(p_ticket_id uuid,p_assignee_id uuid,p_reviewer_id uuid)
 returns void language plpgsql security definer set search_path='' as $$
declare t public.tickets; owner_role public.app_role;
begin
 select * into t from public.tickets where id=p_ticket_id for update;
 if not found or not coalesce((public.is_admin() and t.assigned_to=auth.uid())
    or (public.my_staff_role()='reviewer' and t.reviewer_id=auth.uid()),false)
 then raise exception 'Assignment access denied';end if;
 select role into owner_role from public.profiles where id=p_assignee_id and active and removed_at is null
   and (staff_role='preparer' or role='admin') for share;
 if not found then raise exception 'Choose an active preparer or admin';end if;
 if owner_role='admin' then
   if p_reviewer_id is not null then raise exception 'Choose a preparer before assigning a reviewer';end if;
 else
   perform 1 from public.profiles where id=p_reviewer_id and active and removed_at is null and staff_role='reviewer' for share;
   if not found then raise exception 'Choose an active reviewer';end if;
 end if;
 update public.tickets set assigned_to=p_assignee_id,reviewer_id=p_reviewer_id,
  status=case when status='new' then 'open' else status end where id=t.id;
end $$;

create function public.submit_for_review(p_ticket_id uuid) returns void language plpgsql security definer set search_path='' as $$
declare t public.tickets;
begin
 select * into t from public.tickets where id=p_ticket_id and assigned_to=auth.uid() and public.my_staff_role()='preparer' for update;
 if not found or t.reviewer_id is null or t.status::text in ('completed','complete') then raise exception 'Review submission unavailable';end if;
 if t.submitted_for_review_at is not null then return;end if;
 update public.tickets set submitted_for_review_at=now() where id=t.id;
 -- The existing audience trigger makes this update private to the assigned pair.
 insert into public.ticket_comments(ticket_id,author_id,body,is_system) values(t.id,auth.uid(),'Submitted for review.',true);
end $$;
revoke execute on function public.submit_for_review(uuid) from public,anon;
grant execute on function public.submit_for_review(uuid) to authenticated;

create or replace function public.update_ticket_workflow(p_ticket_id uuid,p_status public.ticket_status,p_priority text)
 returns void language plpgsql security definer set search_path='' as $$
declare t public.tickets;
begin
 select * into t from public.tickets where id=p_ticket_id for update;
 if not found or not coalesce((public.is_admin() and t.assigned_to=auth.uid())
    or (public.my_staff_role()='reviewer' and t.reviewer_id=auth.uid()),false)
 then raise exception 'Workflow access denied';end if;
 update public.tickets set status=p_status,priority=p_priority,submitted_for_review_at=null,
  closed_at=case when p_status::text in ('completed','complete') then coalesce(closed_at,now()) end where id=t.id;
 insert into public.ticket_comments(ticket_id,author_id,body,is_system)
 values(t.id,auth.uid(),'Team changed status from '||replace(t.status::text,'_',' ')||' to '||replace(p_status::text,'_',' ')||'. Priority: '||p_priority,true);
end $$;
