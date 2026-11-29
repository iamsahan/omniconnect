-- Keep Meta's delivery failure reason so the inbox can explain a failed message.
alter table public.messages add column delivery_error text;

drop function public.update_delivery_status(uuid, text, text);

create function public.update_delivery_status(
  p_account_id uuid,
  p_external_message_id text,
  p_status text,
  p_error text default null
) returns void
language sql
security definer
set search_path = ''
as $$
  update public.messages m
  set delivery_status = p_status,
      delivery_error = case when p_status = 'failed' then left(p_error, 300) else m.delivery_error end
  where m.account_id = p_account_id
    and m.external_message_id = p_external_message_id
    and m.direction = 'outbound'
    and (
      p_status = 'failed'
      or array_position(array['sent', 'delivered', 'read'], p_status)
         > coalesce(array_position(array['sent', 'delivered', 'read'], m.delivery_status), 0)
    );
$$;

revoke all on function public.update_delivery_status(uuid, text, text, text) from public, anon, authenticated;
grant execute on function public.update_delivery_status(uuid, text, text, text) to service_role;
