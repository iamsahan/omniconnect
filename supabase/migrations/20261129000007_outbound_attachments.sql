-- Outbound attachments: a reply may carry one file (stored in message-media) with or without text.
alter table public.send_operations drop constraint send_operations_body_check;
alter table public.send_operations add constraint send_operations_body_check check (char_length(body) <= 4096);
alter table public.send_operations add column attachment jsonb;

-- Whether the caller may reply in a conversation (used by Edge Functions before issuing upload URLs).
create function public.can_reply_to(p_conversation_id uuid) returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select coalesce((
    select private.can_reply(private.member_role(c.workspace_id), c.assigned_to, auth.uid())
    from public.conversations c where c.id = p_conversation_id
  ), false)
$$;

revoke all on function public.can_reply_to(uuid) from public, anon;
grant execute on function public.can_reply_to(uuid) to authenticated;

drop function public.begin_send(uuid, uuid, text);

create function public.begin_send(
  p_operation_id uuid,
  p_conversation_id uuid,
  p_body text,
  p_attachment jsonb default null
) returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_uid uuid := auth.uid();
  v_conversation public.conversations%rowtype;
  v_account_status text;
  v_role public.workspace_role;
  v_existing public.send_operations%rowtype;
  v_body text := btrim(coalesce(p_body, ''));
begin
  if v_uid is null then
    raise exception 'not_authenticated' using errcode = '28000';
  end if;

  select * into v_conversation from public.conversations c where c.id = p_conversation_id for update;
  if not found then
    raise exception 'conversation_not_found' using errcode = 'P0002';
  end if;

  v_role := private.member_role(v_conversation.workspace_id);
  if v_role is null or not private.can_reply(v_role, v_conversation.assigned_to, v_uid) then
    raise exception 'forbidden' using errcode = '42501';
  end if;

  select * into v_existing from public.send_operations o where o.id = p_operation_id;
  if found then
    if v_existing.conversation_id <> p_conversation_id or v_existing.requested_by is distinct from v_uid then
      raise exception 'operation_conflict' using errcode = '23505';
    end if;
    return jsonb_build_object('operation_id', v_existing.id, 'status', v_existing.status, 'replay', true);
  end if;

  select a.status into v_account_status from public.connected_accounts a where a.id = v_conversation.account_id;
  if v_account_status <> 'connected' then
    raise exception 'channel_disconnected' using errcode = '55000';
  end if;

  if char_length(v_body) > 4096 or (v_body = '' and p_attachment is null) then
    raise exception 'invalid_body' using errcode = '22023';
  end if;

  -- Files must sit in this conversation's folder and use a supported kind.
  if p_attachment is not null and (
    coalesce(p_attachment ->> 'kind', '') not in ('image', 'video', 'audio', 'document')
    or coalesce(p_attachment ->> 'path', '') not like (v_conversation.workspace_id::text || '/' || p_conversation_id::text || '/out-%')
  ) then
    raise exception 'invalid_attachment' using errcode = '22023';
  end if;

  if v_conversation.kind = 'message' and (
    v_conversation.last_inbound_at is null
    or now() - v_conversation.last_inbound_at >= interval '24 hours'
  ) then
    raise exception 'reply_window_closed' using errcode = '55000';
  end if;

  update public.send_operations o
  set status = 'uncertain', error_code = 'stale_in_flight'
  where o.conversation_id = p_conversation_id
    and o.status = 'sending'
    and o.created_at < now() - interval '2 minutes';

  begin
    insert into public.send_operations (id, workspace_id, conversation_id, requested_by, body, attachment)
    values (p_operation_id, v_conversation.workspace_id, p_conversation_id, v_uid, v_body, p_attachment);
  exception when unique_violation then
    return jsonb_build_object(
      'operation_id', p_operation_id,
      'status', 'blocked',
      'replay', false,
      'blocking_operation_id', (
        select o.id from public.send_operations o
        where o.conversation_id = p_conversation_id and o.status in ('sending', 'uncertain')
      )
    );
  end;

  return jsonb_build_object('operation_id', p_operation_id, 'status', 'sending', 'replay', false);
end;
$$;

revoke all on function public.begin_send(uuid, uuid, text, jsonb) from public, anon;
grant execute on function public.begin_send(uuid, uuid, text, jsonb) to authenticated;

-- Same as before, plus the sent file is recorded on the outbound message.
create or replace function public.complete_send(
  p_operation_id uuid,
  p_status text,
  p_external_message_id text default null,
  p_error_code text default null,
  p_error_message text default null
) returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_op public.send_operations%rowtype;
  v_conversation public.conversations%rowtype;
begin
  if p_status not in ('sent', 'failed', 'uncertain') then
    raise exception 'invalid_status' using errcode = '22023';
  end if;

  update public.send_operations o
  set status = p_status,
      external_message_id = p_external_message_id,
      error_code = p_error_code,
      error_message = left(p_error_message, 500)
  where o.id = p_operation_id and o.status = 'sending'
  returning * into v_op;

  if not found then
    return;
  end if;

  if p_status = 'sent' and p_external_message_id is not null then
    select * into v_conversation from public.conversations c where c.id = v_op.conversation_id;
    perform public.ingest_message(
      p_account_id => v_conversation.account_id,
      p_kind => v_conversation.kind,
      p_thread_id => v_conversation.external_thread_id,
      p_external_message_id => p_external_message_id,
      p_direction => 'outbound',
      p_body => v_op.body,
      p_sent_at => now(),
      p_content_type => coalesce(v_op.attachment ->> 'kind', 'text'),
      p_operation_id => v_op.id,
      p_sent_by => v_op.requested_by
    );
    if v_op.attachment is not null then
      update public.messages m
      set attachments = jsonb_build_array(v_op.attachment), content_type = v_op.attachment ->> 'kind'
      where m.account_id = v_conversation.account_id and m.external_message_id = p_external_message_id;
    end if;
  end if;
end;
$$;
