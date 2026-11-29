-- Inbox, idempotent ingestion and duplicate-safe replies. Roles: admin/marketing full, support_agent own+unassigned, analyst read-only.

-- Tables

create table public.conversations (
  id                    uuid primary key default gen_random_uuid(),
  workspace_id          uuid not null references public.workspaces (id) on delete cascade,
  account_id            uuid not null references public.connected_accounts (id) on delete cascade,
  platform              public.channel_platform not null,
  kind                  text not null check (kind in ('message', 'comment')),
  -- Customer PSID / IGSID / wa_id for direct messages, root comment ID for comments.
  external_thread_id    text not null,
  customer_external_id  text,
  customer_name         text,
  -- Comment context: post/media ID and permalink.
  context               jsonb not null default '{}',
  status                text not null default 'open' check (status in ('open', 'pending', 'resolved')),
  assigned_to           uuid references auth.users (id) on delete set null,
  last_message_at       timestamptz,
  last_message_preview  text,
  -- Drives the 24-hour customer service window for direct messages.
  last_inbound_at       timestamptz,
  unread_count          integer not null default 0 check (unread_count >= 0),
  created_at            timestamptz not null default now(),
  updated_at            timestamptz not null default now(),
  unique (account_id, kind, external_thread_id)
);

create index conversations_inbox_idx
  on public.conversations (workspace_id, last_message_at desc nulls last);
create index conversations_assignee_idx
  on public.conversations (workspace_id, assigned_to);

create table public.messages (
  id                   uuid primary key default gen_random_uuid(),
  workspace_id         uuid not null references public.workspaces (id) on delete cascade,
  conversation_id      uuid not null references public.conversations (id) on delete cascade,
  account_id           uuid not null references public.connected_accounts (id) on delete cascade,
  external_message_id  text not null,
  direction            text not null check (direction in ('inbound', 'outbound')),
  body                 text not null default '',
  content_type         text not null default 'text',
  sender_external_id   text,
  sender_name          text,
  sent_at              timestamptz not null,
  delivery_status      text check (delivery_status in ('sent', 'delivered', 'read', 'failed')),
  operation_id         uuid,
  sent_by              uuid references auth.users (id) on delete set null,
  created_at           timestamptz not null default now(),
  -- Meta retries a webhook until it gets a 2xx. This constraint makes retries no-ops.
  constraint messages_account_external_message_key unique (account_id, external_message_id)
);

create index messages_conversation_idx on public.messages (conversation_id, sent_at);

-- One row per reply attempt. The primary key is the client-generated idempotency key.
create table public.send_operations (
  id                   uuid primary key,
  workspace_id         uuid not null references public.workspaces (id) on delete cascade,
  conversation_id      uuid not null references public.conversations (id) on delete cascade,
  requested_by         uuid references auth.users (id) on delete set null,
  body                 text not null check (char_length(body) between 1 and 4096),
  status               text not null default 'sending'
                         check (status in ('sending', 'sent', 'failed', 'uncertain')),
  external_message_id  text,
  error_code           text,
  error_message        text,
  resolved_by          uuid references auth.users (id) on delete set null,
  resolved_at          timestamptz,
  created_at           timestamptz not null default now(),
  updated_at           timestamptz not null default now()
);

-- One open (sending/uncertain) send per conversation.
create unique index send_operations_one_open_per_conversation
  on public.send_operations (conversation_id)
  where status in ('sending', 'uncertain');

create trigger send_operations_touch before update on public.send_operations
  for each row execute function private.touch_updated_at();
create trigger conversations_touch before update on public.conversations
  for each row execute function private.touch_updated_at();

-- Verified webhook deliveries, stored before processing; server only.
create table public.webhook_events (
  id              uuid primary key default gen_random_uuid(),
  payload_sha256  text not null unique,
  object          text not null,
  payload         jsonb not null,
  status          text not null default 'received' check (status in ('received', 'processed', 'failed')),
  attempts        integer not null default 0,
  last_error      text,
  received_at     timestamptz not null default now(),
  processed_at    timestamptz
);

create index webhook_events_status_idx on public.webhook_events (status, received_at);

-- Access helpers

create function private.can_read_conversation(p_workspace_id uuid, p_assigned_to uuid) returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select case private.member_role(p_workspace_id)
    when 'admin' then true
    when 'marketing' then true
    when 'analyst' then true
    when 'support_agent' then p_assigned_to is null or p_assigned_to = auth.uid()
    else false
  end
$$;

create function private.can_read_conversation_id(p_conversation_id uuid) returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select coalesce((
    select private.can_read_conversation(c.workspace_id, c.assigned_to)
    from public.conversations c
    where c.id = p_conversation_id
  ), false)
$$;

create function private.can_reply(
  p_role public.workspace_role,
  p_assigned_to uuid,
  p_user_id uuid
) returns boolean
language sql
immutable
set search_path = ''
as $$
  -- coalesce: an unassigned conversation (NULL) must yield false, never NULL.
  select coalesce(case p_role
    when 'admin' then true
    when 'marketing' then true
    when 'support_agent' then p_assigned_to = p_user_id
    else false
  end, false)
$$;

-- RLS

alter table public.conversations enable row level security;
alter table public.messages enable row level security;
alter table public.send_operations enable row level security;
alter table public.webhook_events enable row level security;

revoke all on public.conversations, public.messages, public.send_operations, public.webhook_events
  from public, anon, authenticated;
grant select on public.conversations, public.messages, public.send_operations to authenticated;
grant all on public.conversations, public.messages, public.send_operations, public.webhook_events
  to service_role;

create policy conversations_select on public.conversations
  for select to authenticated
  using (private.can_read_conversation(workspace_id, assigned_to));

create policy messages_select on public.messages
  for select to authenticated
  using (private.can_read_conversation_id(conversation_id));

create policy send_operations_select on public.send_operations
  for select to authenticated
  using (private.can_read_conversation_id(conversation_id));

-- webhook_events: RLS enabled, no policies, no client grants.

-- Ingestion (service_role only)

-- Idempotent message insert; inserted = false for retries, echoes and re-syncs.
create function public.ingest_message(
  p_account_id           uuid,
  p_kind                 text,
  p_thread_id            text,
  p_external_message_id  text,
  p_direction            text,
  p_body                 text,
  p_sent_at              timestamptz,
  p_content_type         text default 'text',
  p_customer_id          text default null,
  p_customer_name        text default null,
  p_sender_id            text default null,
  p_sender_name          text default null,
  p_context              jsonb default '{}',
  p_operation_id         uuid default null,
  p_sent_by              uuid default null
) returns table (conversation_id uuid, message_id uuid, inserted boolean)
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_account public.connected_accounts%rowtype;
  v_conversation_id uuid;
  v_message_id uuid;
  v_inserted boolean;
begin
  select * into v_account from public.connected_accounts a where a.id = p_account_id;
  if not found then
    raise exception 'account_not_found' using errcode = 'P0002';
  end if;

  insert into public.conversations (
    workspace_id, account_id, platform, kind, external_thread_id,
    customer_external_id, customer_name, context
  )
  values (
    v_account.workspace_id, v_account.id, v_account.platform, p_kind, p_thread_id,
    p_customer_id, p_customer_name, coalesce(p_context, '{}')
  )
  on conflict (account_id, kind, external_thread_id) do nothing
  returning id into v_conversation_id;

  if v_conversation_id is null then
    select c.id into v_conversation_id
    from public.conversations c
    where c.account_id = p_account_id and c.kind = p_kind and c.external_thread_id = p_thread_id;
  end if;

-- An echo may arrive before our send completes: link the operation instead of duplicating.
  insert into public.messages as m (
    workspace_id, conversation_id, account_id, external_message_id, direction, body,
    content_type, sender_external_id, sender_name, sent_at, delivery_status,
    operation_id, sent_by
  )
  values (
    v_account.workspace_id, v_conversation_id, p_account_id, p_external_message_id, p_direction,
    left(coalesce(p_body, ''), 8000), coalesce(p_content_type, 'text'), p_sender_id, p_sender_name,
    p_sent_at, case when p_direction = 'outbound' then 'sent' end, p_operation_id, p_sent_by
  )
  on conflict (account_id, external_message_id) do update
    set operation_id = excluded.operation_id,
        sent_by = excluded.sent_by
    where m.operation_id is null and excluded.operation_id is not null
  returning m.id, (m.xmax = 0) into v_message_id, v_inserted;

  if v_message_id is null or not v_inserted then
    return query select v_conversation_id, v_message_id, false;
    return;
  end if;

  -- All right-hand sides read the pre-update row, so ordering is safe.
  update public.conversations c set
    last_message_at = greatest(coalesce(c.last_message_at, p_sent_at), p_sent_at),
    last_message_preview = case
      when c.last_message_at is null or p_sent_at >= c.last_message_at
        then left(coalesce(nullif(p_body, ''), '[' || coalesce(p_content_type, 'text') || ']'), 160)
      else c.last_message_preview
    end,
    last_inbound_at = case
      when p_direction = 'inbound'
        then greatest(coalesce(c.last_inbound_at, p_sent_at), p_sent_at)
      else c.last_inbound_at
    end,
    unread_count = c.unread_count + case when p_direction = 'inbound' then 1 else 0 end,
    status = case when p_direction = 'inbound' and c.status = 'resolved' then 'open' else c.status end,
    customer_name = coalesce(p_customer_name, c.customer_name),
    customer_external_id = coalesce(c.customer_external_id, p_customer_id)
  where c.id = v_conversation_id;

  return query select v_conversation_id, v_message_id, true;
end;
$$;

-- WhatsApp delivery receipts. Status only moves forward (sent -> delivered -> read).
create function public.update_delivery_status(
  p_account_id uuid,
  p_external_message_id text,
  p_status text
) returns void
language sql
security definer
set search_path = ''
as $$
  update public.messages m
  set delivery_status = p_status
  where m.account_id = p_account_id
    and m.external_message_id = p_external_message_id
    and m.direction = 'outbound'
    and (
      p_status = 'failed'
      or array_position(array['sent', 'delivered', 'read'], p_status)
         > coalesce(array_position(array['sent', 'delivered', 'read'], m.delivery_status), 0)
    );
$$;

-- Reply safety

-- Claims a send as the caller (role, 24h window, one open send); replaying an operation_id never resends.
create function public.begin_send(
  p_operation_id uuid,
  p_conversation_id uuid,
  p_body text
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

  if char_length(btrim(coalesce(p_body, ''))) not between 1 and 4096 then
    raise exception 'invalid_body' using errcode = '22023';
  end if;

  if v_conversation.kind = 'message' and (
    v_conversation.last_inbound_at is null
    or now() - v_conversation.last_inbound_at >= interval '24 hours'
  ) then
    raise exception 'reply_window_closed' using errcode = '55000';
  end if;

-- A send stuck in 'sending' for 2+ minutes has an unknown outcome.
  update public.send_operations o
  set status = 'uncertain', error_code = 'stale_in_flight'
  where o.conversation_id = p_conversation_id
    and o.status = 'sending'
    and o.created_at < now() - interval '2 minutes';

  -- Returned (not raised) so the stale-to-uncertain update above still commits.
  begin
    insert into public.send_operations (id, workspace_id, conversation_id, requested_by, body)
    values (p_operation_id, v_conversation.workspace_id, p_conversation_id, v_uid, btrim(p_body));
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

-- Called by the send-reply Edge Function (service_role) with the provider outcome.
create function public.complete_send(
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
    return; -- already completed or marked stale: never overwrite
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
      p_operation_id => v_op.id,
      p_sent_by => v_op.requested_by
    );
  end if;
end;
$$;

-- After checking the platform, a manager records whether an uncertain reply was delivered.
create function public.resolve_uncertain_send(p_operation_id uuid, p_delivered boolean) returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_op public.send_operations%rowtype;
begin
  select * into v_op from public.send_operations o where o.id = p_operation_id for update;
  if not found then
    raise exception 'operation_not_found' using errcode = 'P0002';
  end if;
  if private.member_role(v_op.workspace_id) not in ('admin', 'marketing') then
    raise exception 'forbidden' using errcode = '42501';
  end if;
  if v_op.status <> 'uncertain' then
    raise exception 'operation_not_uncertain' using errcode = '55000';
  end if;

  update public.send_operations o
  set status = case when p_delivered then 'sent' else 'failed' end,
      error_code = case when p_delivered then null else 'confirmed_not_delivered' end,
      resolved_by = auth.uid(),
      resolved_at = now()
  where o.id = p_operation_id;

  perform private.audit(v_op.workspace_id, 'send.resolved', p_operation_id::text,
    jsonb_build_object('delivered', p_delivered));
end;
$$;

-- Conversation workflow RPCs

create function public.assign_conversation(p_conversation_id uuid, p_assignee uuid) returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_conversation public.conversations%rowtype;
  v_role public.workspace_role;
  v_assignee_role public.workspace_role;
begin
  select * into v_conversation from public.conversations c where c.id = p_conversation_id for update;
  if not found then
    raise exception 'conversation_not_found' using errcode = 'P0002';
  end if;

  v_role := private.member_role(v_conversation.workspace_id);

  if v_role in ('admin', 'marketing') then
    null; -- managers may assign to anyone who can reply, or unassign
  elsif v_role = 'support_agent'
        and v_conversation.assigned_to is null
        and p_assignee = auth.uid() then
    null; -- agents may claim unassigned conversations for themselves
  else
    raise exception 'forbidden' using errcode = '42501';
  end if;

  if p_assignee is not null then
    select m.role into v_assignee_role
    from public.workspace_members m
    where m.workspace_id = v_conversation.workspace_id and m.user_id = p_assignee;
    if v_assignee_role is null or v_assignee_role = 'analyst' then
      raise exception 'invalid_assignee' using errcode = '22023';
    end if;
  end if;

  update public.conversations set assigned_to = p_assignee where id = p_conversation_id;
  perform private.audit(v_conversation.workspace_id, 'conversation.assigned', p_conversation_id::text,
    jsonb_build_object('assignee', p_assignee));
end;
$$;

create function public.set_conversation_status(p_conversation_id uuid, p_status text) returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_conversation public.conversations%rowtype;
  v_role public.workspace_role;
begin
  if p_status not in ('open', 'pending', 'resolved') then
    raise exception 'invalid_status' using errcode = '22023';
  end if;

  select * into v_conversation from public.conversations c where c.id = p_conversation_id for update;
  if not found then
    raise exception 'conversation_not_found' using errcode = 'P0002';
  end if;

  v_role := private.member_role(v_conversation.workspace_id);
  if v_role is null or not private.can_reply(v_role, v_conversation.assigned_to, auth.uid()) then
    raise exception 'forbidden' using errcode = '42501';
  end if;

  update public.conversations set status = p_status where id = p_conversation_id;
end;
$$;

create function public.mark_conversation_read(p_conversation_id uuid) returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_conversation public.conversations%rowtype;
  v_role public.workspace_role;
begin
  select * into v_conversation from public.conversations c where c.id = p_conversation_id;
  if not found then
    raise exception 'conversation_not_found' using errcode = 'P0002';
  end if;

  v_role := private.member_role(v_conversation.workspace_id);
  if v_role is null or not private.can_reply(v_role, v_conversation.assigned_to, auth.uid()) then
    return; -- read-only roles do not change shared unread state
  end if;

  update public.conversations
  set unread_count = 0
  where id = p_conversation_id and unread_count <> 0;
end;
$$;

-- Function privileges

revoke all on function private.can_read_conversation(uuid, uuid) from public, anon;
revoke all on function private.can_read_conversation_id(uuid) from public, anon;
revoke all on function private.can_reply(public.workspace_role, uuid, uuid) from public, anon;
grant execute on function private.can_read_conversation(uuid, uuid) to authenticated;
grant execute on function private.can_read_conversation_id(uuid) to authenticated;

-- service_role only
revoke all on function public.ingest_message(uuid, text, text, text, text, text, timestamptz, text, text, text, text, text, jsonb, uuid, uuid)
  from public, anon, authenticated;
revoke all on function public.update_delivery_status(uuid, text, text) from public, anon, authenticated;
revoke all on function public.complete_send(uuid, text, text, text, text) from public, anon, authenticated;
grant execute on function public.ingest_message(uuid, text, text, text, text, text, timestamptz, text, text, text, text, text, jsonb, uuid, uuid)
  to service_role;
grant execute on function public.update_delivery_status(uuid, text, text) to service_role;
grant execute on function public.complete_send(uuid, text, text, text, text) to service_role;

-- authenticated users (each function checks the caller's role itself)
revoke all on function public.begin_send(uuid, uuid, text) from public, anon;
revoke all on function public.resolve_uncertain_send(uuid, boolean) from public, anon;
revoke all on function public.assign_conversation(uuid, uuid) from public, anon;
revoke all on function public.set_conversation_status(uuid, text) from public, anon;
revoke all on function public.mark_conversation_read(uuid) from public, anon;
grant execute on function public.begin_send(uuid, uuid, text) to authenticated;
grant execute on function public.resolve_uncertain_send(uuid, boolean) to authenticated;
grant execute on function public.assign_conversation(uuid, uuid) to authenticated;
grant execute on function public.set_conversation_status(uuid, text) to authenticated;
grant execute on function public.mark_conversation_read(uuid) to authenticated;

-- Realtime (RLS applies to postgres_changes subscriptions)

do $$
begin
  if exists (select 1 from pg_publication where pubname = 'supabase_realtime') then
    alter publication supabase_realtime add table public.conversations, public.messages, public.send_operations;
  end if;
end;
$$;
