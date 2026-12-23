create table public.tax_filing_questionnaires (
  client_id uuid primary key references auth.users (id) on delete cascade,
  level_one_answers jsonb not null default '{}'::jsonb,
  level_one_completed_at timestamptz,
  updated_at timestamptz not null default now()
);

alter table public.tax_filing_questionnaires enable row level security;
revoke all on public.tax_filing_questionnaires from public, anon, authenticated;
grant select on public.tax_filing_questionnaires to authenticated, service_role;

create policy "Clients read their questionnaire and administrators can review progress"
on public.tax_filing_questionnaires for select to authenticated
using ((client_id = auth.uid() and public.current_app_role() = 'client') or public.is_admin());

create function public.start_tax_filing_questionnaire()
returns trigger language plpgsql security definer set search_path = ''
as $$
begin
  insert into public.tax_filing_questionnaires (client_id)
  values (new.user_id) on conflict (client_id) do nothing;
  return new;
end;
$$;

create trigger start_tax_filing_questionnaire
  after insert or update of user_id on public.tax_organizer_signups
  for each row when (new.user_id is not null)
  execute function public.start_tax_filing_questionnaire();

insert into public.tax_filing_questionnaires (client_id)
  select user_id from public.tax_organizer_signups where user_id is not null
  on conflict (client_id) do nothing;

create function public.save_tax_filing_level_one(p_client_id uuid, p_answers jsonb, p_complete boolean default false)
returns void language plpgsql security definer set search_path = ''
as $$
declare
  client uuid := auth.uid();
  required_answers constant text[] := array[
    'employment', 'self_employment', 'interest_dividends', 'capital_gains', 'rental',
    'retirement', 'benefits', 'digital_assets', 'other_income',
    'dependents', 'care_expenses', 'education', 'home_expenses', 'medical',
    'charity', 'retirement_contributions', 'hsa', 'marketplace',
    'multi_state', 'foreign_activity', 'estimated_payments', 'prior_losses',
    'cancelled_debt', 'tax_notices'
  ];
  saved_answers jsonb;
begin
  if client is null or client is distinct from p_client_id or not exists (
    select 1 from public.profiles
    where id = client and role = 'client' and active and removed_at is null
  ) then
    raise exception 'Questionnaire access denied' using errcode = '42501';
  end if;

  if jsonb_typeof(p_answers) is distinct from 'object' then
    raise exception 'Answers must be an object' using errcode = '22023';
  end if;
  if exists (
    select 1 from jsonb_each(p_answers) as answer
    where not (answer.key = any(required_answers)) or jsonb_typeof(answer.value) <> 'boolean'
  ) then
    raise exception 'Each answer must be Yes or No for a known question' using errcode = '22023';
  end if;

  select level_one_answers into saved_answers from public.tax_filing_questionnaires
    where client_id = client for update;
  if not found then
    raise exception 'Questionnaire access denied' using errcode = '42501';
  end if;
  saved_answers := saved_answers || p_answers;

  if p_complete and not (saved_answers ?& required_answers) then
    raise exception 'Answer every question before continuing' using errcode = '22023';
  end if;
  update public.tax_filing_questionnaires set
    level_one_answers = saved_answers,
    level_one_completed_at = case when p_complete then coalesce(level_one_completed_at, now()) else level_one_completed_at end,
    updated_at = now()
    where client_id = client;
end;
$$;

revoke all on function public.start_tax_filing_questionnaire() from public, anon, authenticated;
revoke all on function public.save_tax_filing_level_one(uuid, jsonb, boolean) from public, anon, authenticated;
grant execute on function public.save_tax_filing_level_one(uuid, jsonb, boolean) to authenticated;
