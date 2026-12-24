-- A follow-up owner is independent of the temporary editor records in organizer_followups.
create table public.organizer_assignments (
  client_id uuid primary key references public.tax_filing_questionnaires(client_id) on delete cascade,
  assistant_id uuid not null references public.profiles(id) on delete cascade
);
create index organizer_assignment_owner on public.organizer_assignments(assistant_id);
alter table public.organizer_assignments enable row level security;
revoke all on public.organizer_assignments from public,anon,authenticated;

-- Randomize per draft. Existing assignments survive edits and new hires.
create function public.assign_pending_organizers(target_client uuid default null)
returns void language sql security definer set search_path='' as $$
  insert into public.organizer_assignments(client_id,assistant_id)
  select q.client_id,owner.id
  from public.tax_filing_questionnaires q
  cross join lateral (
    select p.id from public.profiles p
    where p.id<>q.client_id and p.role='team' and p.staff_role='assistant'
      and p.active and p.removed_at is null
    order by random() limit 1
  ) owner
  where q.submitted_at is null and q.ticket_id is null
    and (target_client is null or q.client_id=target_client)
    and not exists(select from public.organizer_assignments a where a.client_id=q.client_id)
  on conflict (client_id) do nothing
$$;

create function public.route_organizer()
returns trigger language plpgsql security definer set search_path='' as $$
begin
  if new.submitted_at is not null or new.ticket_id is not null then
    delete from public.organizer_assignments where client_id=new.client_id;
  else
    perform public.assign_pending_organizers(new.client_id);
  end if;
  return new;
end $$;
create trigger route_organizer after insert or update of submitted_at,ticket_id
on public.tax_filing_questionnaires for each row execute function public.route_organizer();

-- If the last assistant is disabled, keep drafts pending until another becomes eligible.
create function public.route_after_assistant_change()
returns trigger language plpgsql security definer set search_path='' as $$
declare was_available boolean:=false; available boolean:=false;
begin
  if tg_op<>'INSERT' then
    was_available:=old.role='team' and old.staff_role='assistant' and old.active and old.removed_at is null;
  end if;
  if tg_op<>'DELETE' then
    available:=new.role='team' and new.staff_role='assistant' and new.active and new.removed_at is null;
  end if;
  if coalesce(was_available,false)<>coalesce(available,false) then
    if was_available then
      delete from public.organizer_assignments where assistant_id=old.id;
    end if;
    perform public.assign_pending_organizers();
  end if;
  return null;
end $$;
create trigger route_after_assistant_change after insert or delete or update of role,staff_role,active,removed_at
on public.profiles for each row execute function public.route_after_assistant_change();

create function public.organizer_queue()
returns table(client_id uuid, full_name text, missing text[], assigned_to_me boolean, owner_name text, current_level int)
language sql stable security definer set search_path='' as $$
  select c.client_id,c.full_name,c.missing,coalesce(a.assistant_id=auth.uid(),false),public.staff_text(p.full_name),
    case when q.level_one_completed_at is null then 1 when q.level_two_completed_at is null then 2
         when q.bank_method is null then 3 else 4 end
  from public.organizer_calls() c
  join public.tax_filing_questionnaires q on q.client_id=c.client_id
  left join public.organizer_assignments a on a.client_id=c.client_id
  left join public.profiles p on p.id=a.assistant_id
  where public.my_staff_role()='assistant'
  order by 4 desc,q.updated_at desc,c.client_id
$$;

create function public.organizer_assignment_count()
returns bigint language sql stable security definer set search_path='' as $$
  select count(*) from public.organizer_assignments a
  join public.profiles p on p.id=a.client_id
  where public.my_staff_role()='assistant' and a.assistant_id=auth.uid()
    and p.role='client' and p.active and p.removed_at is null
$$;
revoke all on function public.assign_pending_organizers(uuid),public.route_organizer(),
  public.route_after_assistant_change(),public.organizer_queue(),public.organizer_assignment_count()
  from public,anon,authenticated;
grant execute on function public.organizer_queue(),public.organizer_assignment_count() to authenticated;

select public.assign_pending_organizers();
