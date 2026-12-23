-- Keep the device check on staff data reads and writes, including saved sessions.
create function public.staff_desktop_session() returns boolean
language sql stable security definer set search_path='' as $$
  with request as (
    select coalesce(nullif(current_setting('request.headers',true),'')::jsonb,'{}'::jsonb) as headers
  )
  select exists(
    select from auth.sessions s cross join request r
    where s.id=(auth.jwt()->>'session_id')::uuid and s.user_id=auth.uid()
    and coalesce(r.headers->>'sec-ch-ua-mobile','')<>'?1'
    and concat_ws(' ',s.user_agent,r.headers->>'user-agent') !~*
      '(android|iphone|ipad|ipod|mobile|tablet|iemobile|windows phone|blackberry|bb10|opera mini|opera mobi|silk/|kindle|webos)'
  )
$$;

create function public.workspace_access(mobile boolean default false) returns text
language sql stable security definer set search_path='' as $$
  select case when not p.active or p.removed_at is not null then 'inactive'
    when p.role='team' and (mobile or not public.staff_desktop_session()) then 'desktop_required'
    else p.role::text end
  from public.profiles p where p.id=auth.uid()
$$;
revoke all on function public.workspace_access(boolean),public.staff_desktop_session() from public,anon;
grant execute on function public.workspace_access(boolean),public.staff_desktop_session() to authenticated;

create or replace function public.my_staff_role() returns text
language sql stable security definer set search_path='' as $$
  select staff_role from public.profiles where id=auth.uid() and active and removed_at is null
    and role='team' and public.staff_desktop_session()
$$;

create policy desktop_staff_tickets on public.tickets as restrictive for all to authenticated
  using ((select public.workspace_access(false)) in ('team','client','admin'))
  with check ((select public.workspace_access(false)) in ('team','client','admin'));
create policy desktop_staff_receipts on public.notification_reads as restrictive for all to authenticated
  using ((select public.workspace_access(false)) in ('team','client','admin'))
  with check ((select public.workspace_access(false)) in ('team','client','admin'));

create or replace view public.portal_profiles with (security_barrier=true) as
 select id,role,staff_role,active,frozen_at,removed_at,
 case when public.is_admin() or id=auth.uid() then email else '' end email,
 case when public.is_admin() or id=auth.uid() then coalesce(phone,
   (select nullif(concat_ws(' ',s.answers->>'countryCode',s.answers->>'phone'),'')
    from public.tax_organizer_signups s where s.user_id=p.id)) end phone,
 case when public.is_admin() or id=auth.uid() then job_title end job_title,
 case when public.is_admin() or id=auth.uid() then full_name else public.staff_text(full_name) end full_name
 from public.profiles p where (select public.workspace_access(false)) in ('team','admin','client')
 and (public.is_admin() or id=auth.uid()
 or ((public.my_staff_role()='reviewer') and p.active and p.removed_at is null and (p.staff_role in ('reviewer','preparer') or p.role='admin'))
 or exists(select from public.portal_tickets t where p.id in (t.requester_id,t.assigned_to,t.reviewer_id)));
