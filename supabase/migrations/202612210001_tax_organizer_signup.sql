create table public.tax_organizer_signups (
  id uuid primary key,
  email text not null unique,
  user_id uuid unique references auth.users (id) on delete cascade,
  answers jsonb not null,
  lease_until timestamptz,
  acknowledged_at timestamptz,
  created_at timestamptz not null default now()
);

create table public.tax_organizer_request_limits (
  source_key text not null,
  window_start timestamptz not null,
  requests integer not null default 1,
  primary key (source_key, window_start)
);

alter table public.tax_organizer_signups enable row level security;
alter table public.tax_organizer_request_limits enable row level security;
revoke all on public.tax_organizer_signups, public.tax_organizer_request_limits from public, anon, authenticated;
grant select, insert, update, delete on public.tax_organizer_signups, public.tax_organizer_request_limits to service_role;

create function public.claim_tax_organizer_signup(
  p_id uuid, p_email text, p_answers jsonb, p_source_key text
)
returns text language plpgsql security definer set search_path = ''
as $$
declare
  organizer public.tax_organizer_signups%rowtype;
  request_count integer;
  current_window timestamptz := date_trunc('hour', now());
begin
  insert into public.tax_organizer_request_limits (source_key, window_start)
  values (p_source_key, current_window)
  on conflict (source_key, window_start) do update
    set requests = tax_organizer_request_limits.requests + 1
  returning requests into request_count;

  if request_count > 15 then
    return 'limited';
  end if;

  perform pg_advisory_xact_lock(hashtextextended(p_email, 0));
  select * into organizer
    from public.tax_organizer_signups where email = p_email for update;

  if found then
    if organizer.acknowledged_at is not null then
      return 'accepted';
    end if;
    if organizer.id <> p_id then
      if organizer.user_id is not null then
        return 'accepted';
      end if;
      if organizer.lease_until > now() then
        return 'busy';
      end if;
      delete from public.tax_organizer_signups where id = organizer.id;
    else
      if organizer.lease_until > now() then
        return 'busy';
      end if;
      update public.tax_organizer_signups
        set lease_until = now() + interval '2 minutes', answers = p_answers
        where id = p_id;
      return case when organizer.user_id is null then 'create' else 'deliver' end;
    end if;
  end if;

  if exists (select 1 from auth.users where lower(email) = p_email) then
    return 'accepted';
  end if;

  insert into public.tax_organizer_signups (id, email, answers, lease_until)
    values (p_id, p_email, p_answers, now() + interval '2 minutes');
  return 'create';
end;
$$;

-- The Auth user and organizer association commit together.
create function public.attach_tax_organizer_to_new_user()
returns trigger language plpgsql security definer set search_path = ''
as $$
declare
  organizer_id text := new.raw_app_meta_data ->> 'tax_organizer_signup';
begin
  if organizer_id is not null then
    if tg_op = 'UPDATE' then
      if old.raw_app_meta_data ->> 'tax_organizer_signup' = organizer_id then
        return new;
      end if;
    end if;
    update public.tax_organizer_signups
      set user_id = new.id
      where id = organizer_id::uuid and email = lower(new.email)
        and user_id is null and lease_until > now();
    if not found then
      raise exception 'No active tax organizer submission';
    end if;
  end if;
  return new;
end;
$$;

create trigger attach_tax_organizer_to_new_user
  after insert or update of raw_app_meta_data on auth.users
  for each row execute function public.attach_tax_organizer_to_new_user();

revoke all on function public.claim_tax_organizer_signup(uuid, text, jsonb, text) from public, anon, authenticated;
grant execute on function public.claim_tax_organizer_signup(uuid, text, jsonb, text) to service_role;
revoke all on function public.attach_tax_organizer_to_new_user() from public, anon, authenticated;
