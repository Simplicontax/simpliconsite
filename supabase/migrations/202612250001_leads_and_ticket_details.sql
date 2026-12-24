-- Each assistant may open the same draft. save_organizer_answers locks the
-- questionnaire and compares the original values before accepting each edit.
alter table public.organizer_followups drop constraint organizer_followups_pkey,
  add primary key (client_id,assistant_id);

create or replace function public.organizer_calls()
returns table(client_id uuid, full_name text, missing text[], mine boolean)
language sql stable security definer set search_path='' as $$
  select p.id,public.staff_text(p.full_name),
    array(select k from unnest(public.filing_keys(1)||public.filing_keys(2)) k
      where not ((q.level_one_answers||q.level_two_answers) ? k)),
    f.client_id is not null
  from public.tax_filing_questionnaires q join public.profiles p on p.id=q.client_id
  left join public.organizer_followups f on f.client_id=p.id and f.assistant_id=auth.uid()
  where public.my_staff_role()='assistant' and q.submitted_at is null and q.ticket_id is null
    and p.role='client' and p.active and p.removed_at is null
  order by q.updated_at,p.id
$$;

create or replace function public.open_organizer_for_call(client uuid) returns jsonb
language plpgsql security definer set search_path='' as $$
declare q public.tax_filing_questionnaires; result jsonb;
begin
  if public.my_staff_role() is distinct from 'assistant' then raise exception 'Access denied'; end if;
  select * into q from public.tax_filing_questionnaires where client_id=client and submitted_at is null and ticket_id is null for update;
  if not found or not exists(select from public.organizer_calls() c where c.client_id=client)
    then raise exception 'Organizer unavailable. Refresh the list.'; end if;
  insert into public.organizer_followups values(client,auth.uid()) on conflict do nothing;
  select coalesce(jsonb_object_agg(key,value),'{}') into result
    from jsonb_each(q.level_one_answers||q.level_two_answers)
    where key=any(public.filing_keys(1)||public.filing_keys(2)) and jsonb_typeof(value)='boolean';
  return result;
end $$;

-- Only return explicitly approved fields for the requester's submitted filing.
-- portal_tickets scopes the ticket to the current user, assignment and session.
create function public.ticket_client_details(p_ticket uuid) returns jsonb
language sql stable security definer set search_path='' as $$
  select jsonb_build_object(
    'name',public.staff_text(coalesce(t.requester_name,p.full_name)),
    'year',t.tax_year,'country',t.country,'submitted',q.submitted_at,
    'visa',public.staff_text(s.answers->>'visaStatus'),'birth',s.answers->>'dateOfBirth',
    'occupation',public.staff_text(s.answers->>'occupation'),'marital',s.answers->>'maritalStatus',
    'taxType',case when s.answers->>'taxIdType' in ('SSN','ITIN') then s.answers->>'taxIdType' end,
    'answers',(select jsonb_object_agg(key,value) from jsonb_each(q.level_one_answers||q.level_two_answers)
       where key=any(public.filing_keys(1)||public.filing_keys(2)) and jsonb_typeof(value)='boolean'))
  from public.portal_tickets t
  left join public.profiles p on p.id=t.requester_id
  left join public.tax_filing_questionnaires q on q.ticket_id=t.id and q.client_id=t.requester_id and q.submitted_at is not null
  left join public.tax_organizer_signups s on s.user_id=q.client_id
  where t.id=p_ticket and (public.is_admin() or public.my_staff_role() in ('preparer','reviewer')
    or (t.requester_id=auth.uid() and public.current_app_role()='client'))
$$;

-- Imported prospects have no relationship to portal profiles or client contact fields.
create table public.leads (
  id uuid primary key default gen_random_uuid(),
  full_name text not null check(length(btrim(full_name)) between 1 and 120),
  phone text not null check(phone ~ '^\+[1-9][0-9]{6,14}$') unique,
  email text check(length(email)<=254 and email ~ '^[^[:space:]@]+@[^[:space:]@]+[.][^[:space:]@]+$'),
  source text check(length(source)<=80),
  notes text check(length(notes)<=1000),
  assistant_id uuid not null references public.profiles(id),
  created_by uuid not null references public.profiles(id),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  revision int not null default 0,
  response text,
  outcome text,
  follow_up timestamptz
);
create index leads_owner on public.leads(assistant_id,follow_up);
create table public.lead_activity (
  id uuid primary key default gen_random_uuid(),
  lead_id uuid not null references public.leads(id) on delete cascade,
  author_id uuid not null references public.profiles(id),
  created_at timestamptz not null default now(),
  response text not null,
  outcome text,
  other text,
  comment text,
  follow_up timestamptz
);
create index lead_activity_history on public.lead_activity(lead_id,created_at desc);
alter table public.leads enable row level security;
alter table public.lead_activity enable row level security;
revoke all on public.leads,public.lead_activity from public, anon, authenticated;

create function public.lead_assistants() returns table(id uuid,name text)
language sql stable security definer set search_path='' as $$
  select p.id,p.full_name from public.profiles p where public.is_admin()
    and p.role='team' and p.staff_role='assistant' and p.active and p.removed_at is null order by p.full_name
$$;

create function public.import_leads(p_assistant uuid,p_rows jsonb) returns integer
language plpgsql security definer set search_path='' as $$
declare total int;
begin
  if not exists(select from public.lead_assistants() where id=p_assistant) then raise exception 'Choose an active tax assistant.'; end if;
  if p_rows is null or jsonb_typeof(p_rows)<>'array' or jsonb_array_length(p_rows) not between 1 and 1000
    then raise exception 'Upload between 1 and 1,000 leads.'; end if;
  insert into public.leads(full_name,phone,email,source,notes,assistant_id,created_by)
    select btrim(r.full_name),r.phone,nullif(btrim(r.email),''),nullif(btrim(r.source),''),nullif(btrim(r.notes),''),p_assistant,auth.uid()
    from jsonb_to_recordset(p_rows) as r(full_name text,phone text,email text,source text,notes text)
    on conflict(phone) do nothing;
  get diagnostics total=row_count;
  return total;
end $$;

create function public.list_leads(p_id uuid default null)
returns table(id uuid,full_name text,phone text,email text,source text,notes text,
 assistant_id uuid,owner_name text,created_at timestamptz,updated_at timestamptz,
 revision integer,response text,outcome text,follow_up timestamptz,history jsonb)
language sql stable security definer set search_path='' as $$
  select l.id,l.full_name,l.phone,case when public.is_admin() then l.email end,l.source,l.notes,
    l.assistant_id,p.full_name,l.created_at,l.updated_at,l.revision,l.response,l.outcome,l.follow_up,
    case when p_id is not null then (select jsonb_agg(jsonb_build_object('author',a.full_name,
      'created_at',e.created_at,'response',e.response,'outcome',e.outcome,'other',e.other,
      'comment',e.comment,'follow_up',e.follow_up) order by e.created_at desc,e.id)
      from public.lead_activity e join public.profiles a on a.id=e.author_id where e.lead_id=l.id) end
  from public.leads l join public.profiles p on p.id=l.assistant_id
  where (p_id is null or p_id=l.id) and
    (public.is_admin() or (public.my_staff_role()='assistant' and l.assistant_id=auth.uid()))
  order by l.id
$$;

create function public.assign_leads(p_ids uuid[],p_assistant uuid) returns integer
language plpgsql security definer set search_path='' as $$
declare total int; target text;
begin
  select name into target from public.lead_assistants() where id=p_assistant;
  if not found then raise exception 'Choose an active tax assistant.'; end if;
  with changed as (
    update public.leads set assistant_id=p_assistant,revision=revision+1,updated_at=now()
    where id=any(p_ids) and assistant_id<>p_assistant returning id)
  insert into public.lead_activity(lead_id,author_id,response,comment)
    select id,auth.uid(),'Reassigned','Assigned to '||target from changed;
  get diagnostics total=row_count;
  return total;
end $$;

create function public.log_lead_call(p_id uuid,p_revision int,p_response text,p_outcome text,
  p_other text,p_follow_up timestamptz,p_comment text) returns void
language plpgsql security definer set search_path='' as $$
begin
  if p_response is null or p_response not in ('Scheduled','Line Busy','Switched Off','Voice Mail','Call Answered','Wrong Number')
    or (p_response='Call Answered' and (p_outcome is null or p_outcome not in ('Follow up','Questionnaire filled','Not interested','Other')))
    or (p_response='Scheduled' and p_outcome is distinct from 'Follow up')
    or (p_response not in ('Call Answered','Scheduled') and p_outcome is not null)
    or (p_follow_up is null)<>(p_response='Wrong Number')
    or (p_follow_up is not null and not isfinite(p_follow_up))
    or (p_outcome='Other' and nullif(btrim(p_other),'') is null)
    or (p_outcome is distinct from 'Other' and p_other is not null)
    or length(p_other)>200 or length(p_comment)>2000
    then raise exception 'Check the call response and outcome.'; end if;
  -- Closed outcomes keep their selected date in history without scheduling a callback.
  update public.leads set response=p_response,outcome=p_outcome,
    follow_up=case when p_outcome in ('Not interested','Questionnaire filled') then null else p_follow_up end,
    updated_at=now(),revision=revision+1 where id=p_id and revision=p_revision
    and (public.is_admin() or (public.my_staff_role()='assistant' and assistant_id=auth.uid()));
  if not found then raise exception 'This lead changed or is no longer assigned to you. Refresh the list.'; end if;
  insert into public.lead_activity(lead_id,author_id,response,outcome,other,follow_up,comment)
    values(p_id,auth.uid(),p_response,p_outcome,p_other,p_follow_up,nullif(btrim(p_comment),''));
end $$;
revoke all on function public.ticket_client_details(uuid), public.lead_assistants(), public.import_leads(uuid,jsonb),
 public.list_leads(uuid),public.assign_leads(uuid[],uuid),public.log_lead_call(uuid,int,text,text,text,timestamptz,text) from public,anon;
grant execute on function public.ticket_client_details(uuid), public.lead_assistants(), public.import_leads(uuid,jsonb),
 public.list_leads(uuid),public.assign_leads(uuid[],uuid),public.log_lead_call(uuid,int,text,text,text,timestamptz,text) to authenticated;

-- Import and distribute as a single transaction, including reassignment history.
create function public.distribute_leads(p_plan jsonb,p_rows jsonb,p_ids uuid[]) returns integer
language plpgsql security definer set search_path='' as $$
declare
  allocation record;
  expected int;
  processed int:=0;
  changed int:=0;
  part jsonb;
  inserted int;
begin
  if public.is_admin() is not true then raise exception 'Administrator access required.'; end if;
  if jsonb_typeof(p_plan) is distinct from 'array' or jsonb_array_length(p_plan)=0
    or (p_rows is null)=(p_ids is null) then raise exception 'Invalid lead assignment.'; end if;
  if p_rows is not null then
    if jsonb_typeof(p_rows)<>'array' or jsonb_array_length(p_rows) not between 1 and 1000 then
      raise exception 'Upload between 1 and 1,000 leads.'; end if;
    expected:=jsonb_array_length(p_rows);
  else
    expected:=cardinality(p_ids);
    if expected=0 or expected<>(select count(*) from public.leads where id=any(p_ids))
      then raise exception 'Refresh the lead selection.'; end if;
  end if;
  if (select count(distinct item->>'assistant') from jsonb_array_elements(p_plan) item)<>jsonb_array_length(p_plan)
    then raise exception 'Choose distinct assistants.'; end if;
  for allocation in select (item->>'assistant')::uuid as agent,(item->>'count')::int as qty
      from jsonb_array_elements(p_plan) with ordinality a(item,position) order by position
  loop
    if allocation.qty is null or allocation.qty not between 1 and expected-processed
      then raise exception 'Check the assigned counts.'; end if;
    if p_rows is not null then
      select jsonb_agg(item order by position) into part
        from jsonb_array_elements(p_rows) with ordinality r(item,position)
        where position>processed and position<=processed+allocation.qty;
      inserted:=public.import_leads(allocation.agent,part);
      if inserted<>allocation.qty then
        raise exception 'A phone number already exists. Refresh leads and upload again. No rows were imported.';
      end if;
      changed:=changed+inserted;
    else
      changed:=changed+public.assign_leads(p_ids[processed+1:processed+allocation.qty],allocation.agent);
    end if;
    processed:=processed+allocation.qty;
  end loop;
  if processed<>expected then raise exception 'Assign every lead before saving.'; end if;
  return changed;
end $$;
revoke all on function public.distribute_leads(jsonb,jsonb,uuid[]) from public,anon;
grant execute on function public.distribute_leads(jsonb,jsonb,uuid[]) to authenticated;
