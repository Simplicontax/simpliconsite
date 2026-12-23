-- Keep the assignment check at the point where the service reads encrypted details.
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
      or (staff.role='team' and staff.staff_role='reviewer' and ticket.reviewer_id=staff.id))
$$;

revoke all on function public.read_tax_filing_bank(uuid,uuid) from public,anon,authenticated;
grant execute on function public.read_tax_filing_bank(uuid,uuid) to service_role;
