-- Pre-ticket follow-ups are separate from ticket assignments and bank access.
create table public.organizer_followups (
  client_id uuid primary key references public.tax_filing_questionnaires(client_id) on delete cascade,
  assistant_id uuid not null references public.profiles(id) on delete cascade
);
alter table public.organizer_followups enable row level security;
revoke all on public.organizer_followups from public, anon, authenticated;

drop function public.organizer_calls();
create function public.organizer_calls()
returns table(client_id uuid, full_name text, missing text[], mine boolean)
language sql stable security definer set search_path='' as $$
  select p.id, public.staff_text(p.full_name), m.keys, owner.id is not null
  from public.tax_filing_questionnaires q
  join public.profiles p on p.id=q.client_id
  left join public.organizer_followups f on f.client_id=p.id
  left join public.profiles owner on owner.id=f.assistant_id and owner.active
    and owner.role='team' and owner.staff_role='assistant' and owner.removed_at is null
  cross join lateral (select array(select k from unnest(public.filing_keys(1)||public.filing_keys(2)) k
    where not ((q.level_one_answers||q.level_two_answers) ? k)) as keys) m
  where public.my_staff_role()='assistant' and q.submitted_at is null and q.ticket_id is null
    and p.role='client' and p.active and p.removed_at is null
    and exists(select from public.tax_organizer_signups s where s.user_id=p.id)
    and (owner.id=auth.uid() or (owner.id is null and cardinality(m.keys)>0))
  order by (owner.id is not null) desc, cardinality(m.keys)=0, q.updated_at
$$;

-- All acquisition, release and edit paths take the same lock as client submission.
create function public.open_organizer_for_call(client uuid) returns jsonb
language plpgsql security definer set search_path='' as $$
declare q public.tax_filing_questionnaires; result jsonb;
begin
  if public.my_staff_role() is distinct from 'assistant' then raise exception 'Access denied'; end if;
  select * into q from public.tax_filing_questionnaires where client_id=client and submitted_at is null and ticket_id is null for update;
  if not found or not exists(select from public.organizer_calls() c where c.client_id=client)
    then raise exception 'Organizer unavailable. Refresh the list.'; end if;
  insert into public.organizer_followups values(client,auth.uid())
    on conflict (client_id) do update set assistant_id=excluded.assistant_id;
  select coalesce(jsonb_object_agg(key,value),'{}') into result
    from jsonb_each(q.level_one_answers||q.level_two_answers)
    where key=any(public.filing_keys(1)||public.filing_keys(2)) and jsonb_typeof(value)='boolean';
  return result;
end $$;

create function public.release_organizer_call(client uuid) returns void
language plpgsql security definer set search_path='' as $$
begin
  if public.my_staff_role() is distinct from 'assistant' then raise exception 'Access denied'; end if;
  perform 1 from public.tax_filing_questionnaires where client_id=client and submitted_at is null for update;
  if not found then raise exception 'Organizer unavailable'; end if;
  delete from public.organizer_followups where client_id=client and assistant_id=auth.uid();
  if not found then raise exception 'Access denied'; end if;
end $$;

create function public.save_organizer_answers(client uuid, answers jsonb, original jsonb)
returns void language plpgsql security definer set search_path='' as $$
declare saved jsonb; a jsonb; b jsonb;
begin
  if public.my_staff_role() is distinct from 'assistant' or jsonb_typeof(answers) is distinct from 'object'
    or answers='{}' or jsonb_typeof(original) is distinct from 'object' then raise exception 'Access denied'; end if;
  select level_one_answers,level_two_answers into a,b from public.tax_filing_questionnaires
    where client_id=client and submitted_at is null and ticket_id is null for update;
  if not found or not exists(select from public.organizer_calls() c where c.client_id=client and c.mine)
    then raise exception 'Organizer unavailable. Refresh the list.'; end if;
  saved := a || b;
  if exists(select from jsonb_each(answers) where jsonb_typeof(value)<>'boolean'
    or not(key=any(public.filing_keys(1)||public.filing_keys(2))))
    then raise exception 'Only organizer Yes or No answers are allowed'; end if;
  if exists(select from jsonb_object_keys(answers) k where (saved->k) is distinct from (original->k))
    then raise exception 'An answer changed during this call. Refresh before editing it again.'; end if;
  select a || coalesce(jsonb_object_agg(key,value) filter(where key=any(public.filing_keys(1))),'{}'),
         b || coalesce(jsonb_object_agg(key,value) filter(where key=any(public.filing_keys(2))),'{}')
    into a,b from jsonb_each(answers);
  update public.tax_filing_questionnaires set level_one_answers=a,level_two_answers=b,updated_at=now(),
    level_one_completed_at=case when a ?& public.filing_keys(1) then coalesce(level_one_completed_at,now()) end,
    level_two_completed_at=case when a ?& public.filing_keys(1) and b ?& public.filing_keys(2)
      then coalesce(level_two_completed_at,now()) end
    where client_id=client;
  insert into public.organizer_call_log(client_id,assistant_id,fields)
    values(client,auth.uid(),array(select jsonb_object_keys(answers)));
end $$;

-- Existing clients of this RPC can still fill gaps, never overwrite saved values.
create or replace function public.fill_organizer_gaps(client uuid, answers jsonb)
returns void language plpgsql security definer set search_path='' as $$
begin
  perform public.open_organizer_for_call(client);
  perform public.save_organizer_answers(client,answers,'{}');
end $$;

revoke all on function public.organizer_calls(), public.open_organizer_for_call(uuid),
  public.release_organizer_call(uuid), public.save_organizer_answers(uuid,jsonb,jsonb) from public,anon;
grant execute on function public.organizer_calls(), public.open_organizer_for_call(uuid),
  public.release_organizer_call(uuid), public.save_organizer_answers(uuid,jsonb,jsonb) to authenticated;
