-- Overview metrics for one workspace. SECURITY INVOKER, so RLS scopes every number to what the caller may read.
create function public.workspace_overview(
  p_workspace_id uuid,
  p_days integer default 14,
  p_tz text default 'UTC'
) returns jsonb
language plpgsql
stable
security invoker
set search_path = ''
as $$
declare
  v_days integer := least(greatest(coalesce(p_days, 14), 7), 90);
  v_tz text := case when exists (select 1 from pg_catalog.pg_timezone_names where name = p_tz) then p_tz else 'UTC' end;
  v_today date := (now() at time zone v_tz)::date;
  v_start timestamptz := ((v_today - (v_days - 1))::timestamp at time zone v_tz);
  v_prev_start timestamptz := v_start - make_interval(days => v_days);
  v_result jsonb;
begin
  if private.member_role(p_workspace_id) is null then
    raise exception 'forbidden' using errcode = '42501';
  end if;

  with msgs as (
    select m.conversation_id, m.direction, m.sent_at, c.platform
    from public.messages m
    join public.conversations c on c.id = m.conversation_id
    where m.workspace_id = p_workspace_id and m.sent_at >= v_prev_start
  ),
  days as (
    select d::date as day from generate_series(v_today - (v_days - 1), v_today, interval '1 day') d
  ),
  daily as (
    select d.day,
      count(*) filter (where m.direction = 'inbound') as received,
      count(*) filter (where m.direction = 'outbound') as sent
    from days d
    left join msgs m on (m.sent_at at time zone v_tz)::date = d.day
    group by d.day
    order by d.day
  ),
  first_in as (
    select conversation_id, min(sent_at) as at
    from msgs where direction = 'inbound' and sent_at >= v_start
    group by conversation_id
  ),
  responses as (
    select f.conversation_id,
      (select min(o.sent_at) from msgs o
       where o.conversation_id = f.conversation_id and o.direction = 'outbound' and o.sent_at > f.at) - f.at as wait
    from first_in f
  ),
  last_out as (
    select m.conversation_id, max(m.sent_at) as at
    from public.messages m
    where m.workspace_id = p_workspace_id and m.direction = 'outbound'
    group by m.conversation_id
  ),
  attention as (
    select c.id, coalesce(c.customer_name, c.customer_external_id, 'Customer') as name, c.platform, c.last_inbound_at
    from public.conversations c
    left join last_out lo on lo.conversation_id = c.id
    where c.workspace_id = p_workspace_id
      and c.kind = 'message'
      and c.status <> 'resolved'
      and c.last_inbound_at > now() - interval '24 hours'
      and (lo.at is null or lo.at < c.last_inbound_at)
    order by c.last_inbound_at asc
    limit 5
  )
  select jsonb_build_object(
    'days', v_days,
    'status', (
      select jsonb_build_object(
        'open', count(*) filter (where status = 'open'),
        'pending', count(*) filter (where status = 'pending'),
        'resolved', count(*) filter (where status = 'resolved'),
        'unassigned', count(*) filter (where status <> 'resolved' and assigned_to is null)
      )
      from public.conversations where workspace_id = p_workspace_id
    ),
    'received', (select count(*) from msgs where direction = 'inbound' and sent_at >= v_start),
    'received_prev', (select count(*) from msgs where direction = 'inbound' and sent_at < v_start),
    'sent', (select count(*) from msgs where direction = 'outbound' and sent_at >= v_start),
    'daily', (select coalesce(jsonb_agg(jsonb_build_object('day', day, 'received', received, 'sent', sent) order by day), '[]') from daily),
    'by_platform', (
      select coalesce(jsonb_agg(jsonb_build_object('platform', platform, 'conversations', n) order by n desc), '[]')
      from (
        select platform, count(distinct conversation_id) as n
        from msgs where sent_at >= v_start group by platform
      ) p
    ),
    'median_first_response_seconds', (
      select extract(epoch from percentile_cont(0.5) within group (order by wait))
      from responses where wait is not null
    ),
    'reply_rate', (
      select case when count(*) = 0 then null else round(count(wait)::numeric / count(*), 3) end from responses
    ),
    'attention', (select coalesce(jsonb_agg(to_jsonb(a)), '[]') from attention a)
  ) into v_result;

  return v_result;
end;
$$;

revoke all on function public.workspace_overview(uuid, integer, text) from public, anon;
grant execute on function public.workspace_overview(uuid, integer, text) to authenticated;
