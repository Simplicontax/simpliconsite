-- The third attempt can close an unanswered lead instead of booking another call.
-- Use the activity history so existing scheduled calls count and reassignment does not.
create function public.archive_unanswered_lead(p_id uuid,p_revision integer,p_response text,p_comment text)
returns void language plpgsql security definer set search_path='' as $$
declare attempts integer;
begin
  if public.my_staff_role() is distinct from 'assistant' then raise exception 'Assistant access required.'; end if;
  if p_response is null or p_response not in ('Line Busy','Voice Mail','Switched Off') or length(p_comment)>2000
    then raise exception 'Select an unanswered call response.'; end if;
  perform 1 from public.leads where id=p_id and assistant_id=auth.uid() and revision=p_revision
    and follow_up is not null for update;
  if not found then raise exception 'Lead unavailable or changed. Refresh and try again.'; end if;

  select count(*) into attempts from public.lead_activity e
  where e.lead_id=p_id and e.response in ('Line Busy','Voice Mail','Switched Off','Call Answered','Scheduled')
    and e.follow_up is not null and coalesce(e.outcome,'') not in ('Questionnaire filled','Not interested','Unanswered')
    and e.created_at>coalesce((select max(previous.created_at) from public.lead_activity previous where previous.lead_id=p_id
      and (previous.outcome in ('Questionnaire filled','Not interested','Unanswered') or previous.response='Wrong Number')),'-infinity'::timestamptz);
  if attempts<2 then raise exception 'Save two follow-ups before archiving on the third attempt.'; end if;

  update public.leads set response=p_response,outcome='Unanswered',follow_up=null,
    updated_at=now(),revision=revision+1 where id=p_id;
  insert into public.lead_activity(lead_id,author_id,response,outcome,comment)
    values(p_id,auth.uid(),p_response,'Unanswered',nullif(btrim(p_comment),''));
end $$;

-- Cohorts are selected by creation time. Only aggregate results leave this function.
create function public.admin_work_reports(p_from timestamptz default null,p_until timestamptz default null)
returns jsonb language plpgsql stable security definer set search_path='' as $$
declare report jsonb;
begin
  if public.is_admin() is not true then raise exception 'Administrator access required.'; end if;
  if p_from>=p_until then raise exception 'Choose a valid date range.'; end if;
  with leads_by_group as (
    select l.assistant_id,coalesce(nullif(p.full_name,''),'Unassigned') as owner,
      coalesce(nullif(l.source,''),'Unknown') as source,
      case when l.response='Wrong Number' then 'Wrong Number'
           when l.outcome in ('Not interested','Unanswered','Questionnaire filled') then l.outcome
           when l.response is null and l.follow_up is null then 'Fresh'
           else 'In progress' end as stage, count(*) as total
    from public.leads l left join public.profiles p on p.id=l.assistant_id
    where (p_from is null or l.created_at>=p_from) and (p_until is null or l.created_at<p_until)
    group by 1,2,3,4
  ), tickets_by_group as (
    select t.assigned_to,coalesce(nullif(p.full_name,''),'Unassigned') as owner,
      t.priority,case when t.status::text in ('completed','complete') then 'Completed'
        when t.status::text in ('waiting_for_client','waiting_on_client') then 'Awaiting client'
        when t.status::text in ('pending_for_review','ready_for_review','in_review') or t.submitted_for_review_at is not null then 'In review'
        when t.status::text='new' then 'New'
        when t.status::text='pending' then 'Pending'
        else 'In progress' end as stage,count(*) as total
    from public.tickets t left join public.profiles p on p.id=t.assigned_to
    where (p_from is null or t.created_at>=p_from) and (p_until is null or t.created_at<p_until)
    group by 1,2,3,4
  )
  select jsonb_build_object(
    'leads',coalesce((select jsonb_agg(to_jsonb(g)-'assistant_id') from leads_by_group g),'[]'::jsonb),
    'tickets',coalesce((select jsonb_agg(to_jsonb(g)-'assigned_to') from tickets_by_group g),'[]'::jsonb)
  ) into report;
  return report;
end $$;
revoke all on function public.archive_unanswered_lead(uuid,integer,text,text),
  public.admin_work_reports(timestamptz,timestamptz) from public,anon;
grant execute on function public.archive_unanswered_lead(uuid,integer,text,text),
  public.admin_work_reports(timestamptz,timestamptz) to authenticated;
