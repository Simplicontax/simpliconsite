alter table public.tax_filing_questionnaires
  add column level_two_answers jsonb not null default '{}'::jsonb,
  add column level_two_completed_at timestamptz,
  add column bank_method text check (bank_method in ('direct_deposit', 'later')),
  add column submitted_at timestamptz,
  add column ticket_id uuid unique references public.tickets (id) on delete set null;

create table public.tax_filing_bank_details (
  client_id uuid primary key references public.tax_filing_questionnaires (client_id) on delete cascade,
  encrypted_details text not null
);
alter table public.tax_filing_bank_details enable row level security;
revoke all on public.tax_filing_bank_details from public, anon, authenticated;
grant select on public.tax_filing_bank_details to service_role;

update public.tax_filing_questionnaires
set level_one_completed_at = null
where not (level_one_answers ? 'property');

create function public.save_tax_filing_answers(
  p_client_id uuid, p_level integer, p_answers jsonb, p_complete boolean default false
)
returns void language plpgsql security definer set search_path = ''
as $$
declare
  questionnaire public.tax_filing_questionnaires%rowtype;
  required_answers text[];
  saved_answers jsonb;
begin
  if auth.uid() is null or auth.uid() is distinct from p_client_id or not exists (
    select 1 from public.profiles where id = p_client_id and role = 'client' and active and removed_at is null
  ) then
    raise exception 'Questionnaire access denied' using errcode = '42501';
  end if;
  select * into questionnaire from public.tax_filing_questionnaires where client_id = p_client_id for update;
  if not found or questionnaire.submitted_at is not null then
    raise exception 'Questionnaire is not editable' using errcode = '42501';
  end if;

  if p_level = 1 then
    required_answers := array[
      'employment', 'capital_gains', 'property', 'rental', 'self_employment',
      'interest_dividends', 'retirement', 'digital_assets', 'foreign_activity', 'dependents'
    ];
    saved_answers := questionnaire.level_one_answers;
  elsif p_level = 2 and questionnaire.level_one_completed_at is not null then
    required_answers := array[
      'unemployment', 'state_refund', 'disability_benefits', 'gambling',
      'cancelled_debt', 'estimated_payments'
    ];
    saved_answers := questionnaire.level_two_answers;
  else
    raise exception 'Complete the preceding level first' using errcode = '22023';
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
  saved_answers := saved_answers || p_answers;
  if p_complete and not (saved_answers ?& required_answers) then
    raise exception 'Answer every question before continuing' using errcode = '22023';
  end if;

  if p_level = 1 then
    update public.tax_filing_questionnaires set
      level_one_answers = saved_answers,
      level_one_completed_at = case when p_complete then coalesce(level_one_completed_at, now()) else level_one_completed_at end,
      updated_at = now()
    where client_id = p_client_id;
  else
    update public.tax_filing_questionnaires set
      level_two_answers = saved_answers,
      level_two_completed_at = case when p_complete then coalesce(level_two_completed_at, now()) else level_two_completed_at end,
      updated_at = now()
    where client_id = p_client_id;
  end if;
end;
$$;

create or replace function public.save_tax_filing_level_one(p_client_id uuid, p_answers jsonb, p_complete boolean default false)
returns void language sql security invoker set search_path = ''
as $$ select public.save_tax_filing_answers(p_client_id, 1, p_answers, p_complete) $$;

create function public.save_tax_filing_bank(p_client_id uuid, p_method text, p_encrypted_details text)
returns void language plpgsql security definer set search_path = ''
as $$
declare
  questionnaire public.tax_filing_questionnaires%rowtype;
begin
  if not exists (
    select 1 from public.profiles where id = p_client_id and role = 'client' and active and removed_at is null
  ) then
    raise exception 'Questionnaire access denied' using errcode = '42501';
  end if;
  select * into questionnaire from public.tax_filing_questionnaires where client_id = p_client_id for update;
  if not found or questionnaire.submitted_at is not null or questionnaire.level_two_completed_at is null then
    raise exception 'Bank details are not editable' using errcode = '42501';
  end if;

  if p_method = 'direct_deposit' and p_encrypted_details is not null then
    insert into public.tax_filing_bank_details (client_id, encrypted_details)
    values (p_client_id, p_encrypted_details)
    on conflict (client_id) do update set encrypted_details = excluded.encrypted_details;
  elsif p_method = 'later' and p_encrypted_details is null then
    delete from public.tax_filing_bank_details where client_id = p_client_id;
  else
    raise exception 'Choose a valid bank option' using errcode = '22023';
  end if;
  update public.tax_filing_questionnaires
    set bank_method = p_method, updated_at = now() where client_id = p_client_id;
end;
$$;

create function public.submit_tax_filing_questionnaire(p_client_id uuid, p_tax_year integer)
returns jsonb language plpgsql security definer set search_path = ''
as $$
declare
  profile public.profiles%rowtype;
  questionnaire public.tax_filing_questionnaires%rowtype;
  answers jsonb;
  topics text;
  new_ticket uuid;
begin
  if auth.uid() is null or auth.uid() is distinct from p_client_id then
    raise exception 'Questionnaire access denied' using errcode = '42501';
  end if;
  select * into profile from public.profiles
    where id = p_client_id and role = 'client' and active and removed_at is null;
  if not found then
    raise exception 'Questionnaire access denied' using errcode = '42501';
  end if;
  select * into questionnaire from public.tax_filing_questionnaires where client_id = p_client_id for update;
  if not found then
    raise exception 'Questionnaire access denied' using errcode = '42501';
  end if;
  if questionnaire.submitted_at is not null then
    return jsonb_build_object('ticket_id', questionnaire.ticket_id, 'created', false);
  end if;
  if questionnaire.level_one_completed_at is null or questionnaire.level_two_completed_at is null
    or questionnaire.bank_method is null then
    raise exception 'Complete the preceding levels first' using errcode = '22023';
  end if;
  if p_tax_year is null or p_tax_year < 2000 or p_tax_year > extract(year from current_date)::integer then
    raise exception 'Choose a valid tax year' using errcode = '22023';
  end if;

  answers := questionnaire.level_one_answers || questionnaire.level_two_answers;
  select string_agg(topic.label, ', ' order by topic.label) into topics
  from (values
    ('employment', 'Employment income'), ('capital_gains', 'Capital gains or losses'),
    ('property', 'Real estate'), ('rental', 'Rental income'), ('self_employment', 'Self-employment'),
    ('interest_dividends', 'Interest or dividends'), ('retirement', 'Retirement or Social Security'),
    ('digital_assets', 'Digital assets'), ('foreign_activity', 'International filing'),
    ('dependents', 'Dependents'), ('unemployment', 'Unemployment compensation'),
    ('state_refund', 'State or local tax refund'), ('disability_benefits', 'Disability or paid leave benefits'),
    ('gambling', 'Gambling winnings or prizes'), ('cancelled_debt', 'Cancelled debt'),
    ('estimated_payments', 'Estimated tax payments')
  ) as topic(key, label)
  where answers -> topic.key = 'true'::jsonb;

  insert into public.tickets (requester_id, requester_email, requester_name, subject, country, tax_year, description)
  values (
    p_client_id, profile.email, profile.full_name, 'U.S. tax filing questionnaire', 'United States', p_tax_year,
    'Tax Questionnaire submitted. The client can upload documents through this ticket.'
      || case when topics is null then '' else E'\n\nReported topics: ' || topics end
  ) returning id into new_ticket;

  update public.tax_filing_questionnaires
    set ticket_id = new_ticket, submitted_at = now(), updated_at = now()
    where client_id = p_client_id;
  return jsonb_build_object('ticket_id', new_ticket, 'created', true);
end;
$$;

create function public.read_tax_filing_bank(p_staff_id uuid, p_ticket_id uuid)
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
    and ((staff.role = 'admin' and lower(staff.email) = 'info@simplicontax.com')
      or (staff.role = 'team' and ticket.assigned_to = staff.id))
$$;

revoke all on function public.save_tax_filing_answers(uuid, integer, jsonb, boolean) from public, anon, authenticated;
revoke all on function public.save_tax_filing_bank(uuid, text, text) from public, anon, authenticated;
revoke all on function public.submit_tax_filing_questionnaire(uuid, integer) from public, anon, authenticated;
revoke all on function public.read_tax_filing_bank(uuid, uuid) from public, anon, authenticated;
grant execute on function public.save_tax_filing_answers(uuid, integer, jsonb, boolean) to authenticated;
grant execute on function public.save_tax_filing_bank(uuid, text, text) to service_role;
grant execute on function public.submit_tax_filing_questionnaire(uuid, integer) to authenticated;
grant execute on function public.read_tax_filing_bank(uuid, uuid) to service_role;
