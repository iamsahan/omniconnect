-- Housekeeping: remove expired OAuth artifacts and old webhook payloads.

create function public.purge_expired_records() returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_states integer;
  v_pending integer;
  v_events integer;
begin
  delete from public.oauth_states where expires_at < now();
  get diagnostics v_states = row_count;

  delete from public.pending_connections where expires_at < now();
  get diagnostics v_pending = row_count;

  -- Raw payloads contain customer data; keep processed ones for 14 days only.
  delete from public.webhook_events
  where status = 'processed' and received_at < now() - interval '14 days';
  get diagnostics v_events = row_count;

  return jsonb_build_object('oauth_states', v_states, 'pending_connections', v_pending, 'webhook_events', v_events);
end;
$$;

revoke all on function public.purge_expired_records() from public, anon, authenticated;
grant execute on function public.purge_expired_records() to service_role;

-- Schedule hourly when pg_cron is enabled (Supabase: Database > Extensions > pg_cron).
do $$
begin
  if exists (select 1 from pg_extension where extname = 'pg_cron') then
    perform cron.schedule('omniconnect-purge-expired', '17 * * * *', 'select public.purge_expired_records()');
  end if;
end;
$$;

-- Data deletion callback: map Meta's app-scoped user ID to the Supabase user who signed in with it.
create function public.find_user_by_facebook_id(p_provider_id text) returns uuid
language sql
stable
security definer
set search_path = ''
as $$
  select i.user_id from auth.identities i
  where i.provider = 'facebook' and i.provider_id = p_provider_id
  limit 1
$$;

revoke all on function public.find_user_by_facebook_id(text) from public, anon, authenticated;
grant execute on function public.find_user_by_facebook_id(text) to service_role;
