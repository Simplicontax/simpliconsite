-- Profile writes go through edit_user_profile. Password changes remain in Auth.
drop policy if exists "Users update own profile" on public.profiles;
revoke update(full_name,phone,job_title,email) on public.profiles from public,anon,authenticated;

-- Only an approved address change may reach the Auth email trigger. Keep the
-- related edits pending until Auth commits, so a rejected address changes nothing.
create table public.pending_profile_edits (
  target uuid primary key references public.profiles(id) on delete cascade,
  edit_id uuid not null unique default gen_random_uuid(),
  actor uuid not null references public.profiles(id) on delete cascade,
  old_email text not null, email text not null, full_name text not null,
  phone text not null, job_title text not null,
  expires_at timestamptz not null default now()+interval '90 seconds'
);
alter table public.pending_profile_edits enable row level security;
revoke all on public.pending_profile_edits from public,anon,authenticated;
grant select,delete on public.pending_profile_edits to service_role;

create function public.edit_user_profile(
  member uuid, original_email text, new_email text, new_name text, new_phone text, new_title text
) returns uuid language plpgsql security definer set search_path='' as $$
declare
  target_profile public.profiles;
  pending uuid;
begin
  if not public.is_admin() then raise exception 'Administrator access required' using errcode='42501'; end if;
  select * into target_profile from public.profiles where id=member and removed_at is null for update;
  if not found or lower(target_profile.email) is distinct from lower(original_email) then
    raise exception 'Profile changed. Refresh Users and try again.';
  end if;
  new_name=btrim(coalesce(new_name,''));
  new_email=lower(btrim(coalesce(new_email,'')));
  new_phone=btrim(coalesce(new_phone,''));
  new_title=btrim(coalesce(new_title,''));
  if length(new_name) not between 1 and 150 or length(new_title)>120 or length(new_phone)>40
     or length(new_email)>254 or new_email !~ '^[^@[:space:]]+@[^@[:space:]]+[.][^@[:space:]]+$'
     or (new_phone<>'' and new_phone !~ '^[+0-9() .-]*[0-9][0-9() .-]*$') then
    raise exception 'Check the name, email address and phone number.';
  end if;
  if target_profile.role<>'client' and new_email !~ '^[^@[:space:]]+@simplicontax[.]com$' then
    raise exception 'Use a @simplicontax.com work address.';
  end if;
  delete from public.pending_profile_edits where expires_at<=now();
  if exists(select from public.pending_profile_edits where target=member) then
    raise exception 'A profile update is in progress.';
  end if;
  if new_email=lower(target_profile.email) then
    update public.profiles set full_name=new_name,phone=new_phone,job_title=new_title where id=member;
    return null;
  end if;
  if lower(target_profile.email)='info@simplicontax.com' or new_email='info@simplicontax.com' then
    raise exception 'The primary administrator address is reserved.';
  end if;
  if exists(select from public.profiles where lower(email)=new_email and id<>member)
    or exists(select from public.tax_organizer_signups where lower(email)=new_email and user_id is distinct from member) then
    raise exception 'This email address is already in use.';
  end if;
  insert into public.pending_profile_edits(target,actor,old_email,email,full_name,phone,job_title)
    values(member,auth.uid(),lower(target_profile.email),new_email,new_name,new_phone,new_title)
    returning edit_id into pending;
  return pending;
end $$;
revoke all on function public.edit_user_profile(uuid,text,text,text,text,text) from public,anon;
grant execute on function public.edit_user_profile(uuid,text,text,text,text,text) to authenticated;

create function public.apply_admin_email_edit() returns trigger
language plpgsql security definer set search_path='' as $$
declare edit public.pending_profile_edits;
begin
  delete from public.pending_profile_edits e where e.target=new.id and e.expires_at>now()
    and e.old_email=lower(old.email) and e.email=lower(new.email)
    and exists(select from public.profiles p where p.id=e.actor and p.active and p.removed_at is null and p.role='admin')
    returning * into edit;
  if not found then raise exception 'Email changes require administrator approval'; end if;
  update public.profiles set email=edit.email,full_name=edit.full_name,phone=edit.phone,job_title=edit.job_title
    where id=new.id and removed_at is null and lower(email)=edit.old_email;
  if not found then raise exception 'Profile is unavailable'; end if;
  update public.tax_organizer_signups set email=edit.email where user_id=new.id;
  return new;
end $$;
drop trigger staff_auth_email on auth.users;
create trigger admin_auth_email after update of email on auth.users for each row
  when (old.email is distinct from new.email) execute function public.apply_admin_email_edit();

-- Leave manually entered contacts on tickets owned by an admin untouched.
create function public.sync_client_ticket_contact() returns trigger
language plpgsql security definer set search_path='' as $$
begin
  update public.tickets set requester_name=new.full_name,requester_email=new.email where requester_id=new.id;
  return new;
end $$;
create trigger client_ticket_contact after update of email,full_name on public.profiles for each row
  when (new.role='client' and (new.email is distinct from old.email or new.full_name is distinct from old.full_name))
  execute function public.sync_client_ticket_contact();
revoke all on function public.apply_admin_email_edit(),public.sync_client_ticket_contact() from public,anon,authenticated;

-- An explicitly cleared phone must not revert to the original organizer answer.
create or replace view public.portal_profiles with (security_barrier=true) as
 select id,role,staff_role,active,frozen_at,removed_at,
 case when public.is_admin() or id=auth.uid() then email else '' end email,
 case when public.is_admin() or id=auth.uid() then coalesce(phone,
   (select nullif(concat_ws(' ',s.answers->>'countryCode',s.answers->>'phone'),'')
    from public.tax_organizer_signups s where s.user_id=p.id)) end phone,
 case when public.is_admin() or id=auth.uid() then job_title end job_title,
 case when public.is_admin() or id=auth.uid() then full_name else public.staff_text(full_name) end full_name
 from public.profiles p where public.is_admin() or id=auth.uid()
 or ((public.my_staff_role()='reviewer') and p.active and p.removed_at is null and (p.staff_role in ('reviewer','preparer') or p.role='admin'))
 or exists(select from public.portal_tickets t where p.id in (t.requester_id,t.assigned_to,t.reviewer_id));
