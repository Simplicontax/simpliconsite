-- Approvals follow a Supabase session across token refreshes, never across sign-ins.
create table public.staff_logins (
  session_id uuid primary key references auth.sessions(id) on delete cascade,
  request_id uuid unique not null default gen_random_uuid(),
  member_id uuid not null references public.profiles(id) on delete cascade,
  state text not null default 'pending' check (state in ('pending','approved','rejected','revoked')),
  pc_name text check (length(pc_name) <= 64),
  requested_at timestamptz not null default now(),
  last_seen timestamptz not null default now(),
  decided_at timestamptz,
  decided_by uuid
);
alter table public.staff_logins enable row level security;
revoke all on public.staff_logins from public, anon, authenticated;
create index staff_logins_member on public.staff_logins(member_id);

create or replace function public.workspace_access(mobile boolean default false) returns text
language sql stable security definer set search_path='' as $$
  select case
    when not p.active or p.removed_at is not null then 'inactive'
    when p.role <> 'team' then p.role::text
    when mobile or not public.staff_desktop_session() then 'desktop_required'
    when exists(select from auth.sessions s where s.id=(auth.jwt()->>'session_id')::uuid
      and s.not_after<=now()) then 'inactive'
    when l.state='approved' then 'team'
    when l.state in ('rejected','revoked') then l.state
    else 'approval_required' end
  from public.profiles p left join public.staff_logins l on l.member_id=p.id
    and l.session_id=(auth.jwt()->>'session_id')::uuid
  where p.id=auth.uid()
$$;

-- Security-definer views and organizer functions use this gate as well as table RLS.
create or replace function public.my_staff_role() returns text
language sql stable security definer set search_path='' as $$
  select staff_role from public.profiles where id=auth.uid() and public.workspace_access(false)='team'
$$;

create function public.staff_check_in() returns jsonb
language plpgsql security definer set search_path='' as $$
declare
  sid uuid := (auth.jwt()->>'session_id')::uuid;
  access text := public.workspace_access(false);
  ref uuid;
begin
  if access='approval_required' then
    insert into public.staff_logins(session_id,member_id) values(sid,auth.uid())
      on conflict(session_id) do nothing;
  end if;
  if access in ('approval_required','team') then
    update public.staff_logins set last_seen=now()
      where session_id=sid and member_id=auth.uid() and last_seen < now()-interval '30 seconds';
    select request_id into ref from public.staff_logins where session_id=sid and member_id=auth.uid();
  end if;
  return jsonb_build_object('access',access,'reference',upper(left(ref::text,8)));
end $$;

create function public.admin_staff_logins() returns table(
  request_id uuid, full_name text, email text, staff_role text, state text, pc_name text,
  user_agent text, ip text, requested_at timestamptz, last_seen timestamptz
) language plpgsql stable security definer set search_path='' as $$
begin
  if not public.is_admin() then raise exception 'Administrator access required'; end if;
  return query select l.request_id,p.full_name::text,p.email::text,p.staff_role,l.state,l.pc_name,
    left(s.user_agent,512),split_part(s.ip::text,'/',1),l.requested_at,l.last_seen
    from public.staff_logins l join public.profiles p on p.id=l.member_id
    join auth.sessions s on s.id=l.session_id and s.user_id=p.id
    where p.role='team' and p.active and p.removed_at is null
      and l.state in ('pending','approved') and (s.not_after is null or s.not_after>now())
    order by l.requested_at desc;
end $$;

create function public.manage_staff_login(action text, request uuid default null, pc_label text default null)
returns integer language plpgsql security definer set search_path='' as $$
declare affected integer;
begin
  if not public.is_admin() then raise exception 'Administrator access required'; end if;
  if action='revoke_all' and request is null then
    update public.staff_logins set state='revoked',decided_at=now(),decided_by=auth.uid() where state='approved';
  elsif action in ('approve','reject','revoke') and request is not null then
    update public.staff_logins l set
      state=case action when 'approve' then 'approved' when 'reject' then 'rejected' else 'revoked' end,
      pc_name=case when action='approve' then nullif(btrim(pc_label),'') else l.pc_name end,
      decided_at=now(),decided_by=auth.uid()
    where l.request_id=request
      and l.state=case when action='revoke' then 'approved' else 'pending' end
      and exists(select from auth.sessions s where s.id=l.session_id and s.user_id=l.member_id
        and (s.not_after is null or s.not_after>now()))
      and exists(select from public.profiles p where p.id=l.member_id and p.role='team'
        and p.active and p.removed_at is null);
    if not found then raise exception 'This sign-in is no longer available. Refresh and try again.'; end if;
  else raise exception 'Invalid sign-in action'; end if;
  get diagnostics affected = row_count;
  return affected;
end $$;

create function public.retire_staff_logins() returns trigger
language plpgsql security definer set search_path='' as $$
begin
  update public.staff_logins set state='revoked',decided_at=now(),decided_by=auth.uid()
    where member_id=new.id and state in ('pending','approved');
  return new;
end $$;
create trigger retire_changed_staff after update of role,staff_role,active,removed_at on public.profiles
  for each row when (old.role='team' and (old.role,old.staff_role,old.active,old.removed_at)
    is distinct from (new.role,new.staff_role,new.active,new.removed_at))
  execute function public.retire_staff_logins();

revoke execute on function public.retire_staff_logins(), public.staff_check_in(), public.admin_staff_logins(),
  public.manage_staff_login(text,uuid,text) from public, anon, authenticated;
grant execute on function public.staff_check_in(), public.admin_staff_logins(),
  public.manage_staff_login(text,uuid,text) to authenticated;

create policy approved_template_access on public.tax_organizer_templates as restrictive for select to authenticated
  using ((select public.workspace_access(false)) in ('admin','team','client'));
create policy approved_file_access on storage.objects as restrictive for all to authenticated
  using (bucket_id not in ('ticket-documents','tax-organizers') or (select public.workspace_access(false)) in ('admin','team','client'))
  with check (bucket_id not in ('ticket-documents','tax-organizers') or (select public.workspace_access(false)) in ('admin','team','client'));
