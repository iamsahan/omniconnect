-- Tenancy, roles, channel connections and server-only secrets (RLS on every table).

create schema if not exists private;
revoke all on schema private from public;
grant usage on schema private to authenticated, service_role;

-- Types

create type public.workspace_role as enum ('admin', 'marketing', 'support_agent', 'analyst');
create type public.channel_platform as enum ('facebook', 'instagram', 'whatsapp');

-- Shared trigger

create function private.touch_updated_at() returns trigger
language plpgsql
set search_path = ''
as $$
begin
  new.updated_at := now();
  return new;
end;
$$;

-- Workspaces and membership

create table public.workspaces (
  id          uuid primary key default gen_random_uuid(),
  name        text not null check (char_length(btrim(name)) between 2 and 80),
  created_by  uuid references auth.users (id) on delete set null,
  created_at  timestamptz not null default now(),
  updated_at  timestamptz not null default now()
);

create table public.workspace_members (
  workspace_id  uuid not null references public.workspaces (id) on delete cascade,
  user_id       uuid not null references auth.users (id) on delete cascade,
  role          public.workspace_role not null,
  display_name  text not null default '',
  email         text not null default '',
  created_at    timestamptz not null default now(),
  primary key (workspace_id, user_id)
);

create index workspace_members_user_idx on public.workspace_members (user_id);

create trigger workspaces_touch before update on public.workspaces
  for each row execute function private.touch_updated_at();

-- Caller's role in a workspace; SECURITY DEFINER avoids recursive RLS in policies.
create function private.member_role(p_workspace_id uuid) returns public.workspace_role
language sql
stable
security definer
set search_path = ''
as $$
  select m.role
  from public.workspace_members m
  where m.workspace_id = p_workspace_id
    and m.user_id = auth.uid()
$$;

create function private.is_member(p_workspace_id uuid) returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select private.member_role(p_workspace_id) is not null
$$;

-- Audit log (append-only, written by RPCs and Edge Functions)

create table public.audit_logs (
  id            bigint generated always as identity primary key,
  workspace_id  uuid not null references public.workspaces (id) on delete cascade,
  actor_id      uuid references auth.users (id) on delete set null,
  action        text not null,
  target        text,
  details       jsonb not null default '{}',
  created_at    timestamptz not null default now()
);

create index audit_logs_workspace_idx on public.audit_logs (workspace_id, created_at desc);

create function private.audit(
  p_workspace_id uuid,
  p_action text,
  p_target text,
  p_details jsonb default '{}'
) returns void
language sql
security definer
set search_path = ''
as $$
  insert into public.audit_logs (workspace_id, actor_id, action, target, details)
  values (p_workspace_id, auth.uid(), p_action, p_target, coalesce(p_details, '{}'));
$$;

-- Connected channel accounts (public metadata only, never tokens)

create table public.connected_accounts (
  id               uuid primary key default gen_random_uuid(),
  workspace_id     uuid not null references public.workspaces (id) on delete cascade,
  platform         public.channel_platform not null,
  -- Facebook Page ID, Instagram professional account ID or WhatsApp phone number ID.
  external_id      text not null,
  display_name     text not null,
  status           text not null default 'connected'
                     check (status in ('connected', 'disconnected', 'reauth_required')),
  connection_mode  text not null
                     check (connection_mode in ('oauth', 'embedded_signup', 'sandbox')),
  -- Non-secret identifiers such as page_id, waba_id, username, display_phone_number.
  metadata         jsonb not null default '{}',
  granted_scopes   text[] not null default '{}',
  connected_by     uuid references auth.users (id) on delete set null,
  connected_at     timestamptz not null default now(),
  updated_at       timestamptz not null default now(),
  unique (workspace_id, platform, external_id)
);

-- Webhook routing: Meta identifies the asset, not the workspace.
create index connected_accounts_routing_idx
  on public.connected_accounts (platform, external_id)
  where status = 'connected';

create trigger connected_accounts_touch before update on public.connected_accounts
  for each row execute function private.touch_updated_at();

-- Server-only secret and OAuth state tables

-- Tokens are AES-256-GCM encrypted by Edge Functions ("v<key>.<iv>.<ct>", AAD = account_id).
create table public.channel_credentials (
  account_id         uuid primary key references public.connected_accounts (id) on delete cascade,
  workspace_id       uuid not null references public.workspaces (id) on delete cascade,
  token_type         text not null check (token_type in ('page', 'business_integration', 'system_user')),
  encrypted_token    text not null,
  key_version        smallint not null default 1,
  expires_at         timestamptz,
  last_validated_at  timestamptz,
  created_at         timestamptz not null default now(),
  updated_at         timestamptz not null default now()
);

create trigger channel_credentials_touch before update on public.channel_credentials
  for each row execute function private.touch_updated_at();

-- Stores only the state hash; rows are deleted on use (single use).
create table public.oauth_states (
  state_hash    text primary key check (state_hash ~ '^[0-9a-f]{64}$'),
  workspace_id  uuid not null references public.workspaces (id) on delete cascade,
  user_id       uuid not null references auth.users (id) on delete cascade,
  purpose       public.channel_platform not null,
  expires_at    timestamptz not null,
  created_at    timestamptz not null default now()
);

create index oauth_states_expiry_idx on public.oauth_states (expires_at);

-- Discovered assets awaiting user confirmation; tokens stay encrypted in encrypted_payload.
create table public.pending_connections (
  id                 uuid primary key default gen_random_uuid(),
  workspace_id       uuid not null references public.workspaces (id) on delete cascade,
  user_id            uuid not null references auth.users (id) on delete cascade,
  platform           public.channel_platform not null,
  encrypted_payload  text not null,
  assets             jsonb not null,
  granted_scopes     text[] not null default '{}',
  expires_at         timestamptz not null,
  created_at         timestamptz not null default now()
);

-- Meta data-deletion callback requests (https://developers.facebook.com/docs/development/create-an-app/app-dashboard/data-deletion-callback).
create table public.data_deletion_requests (
  confirmation_code  text primary key,
  meta_user_id       text not null,
  status             text not null default 'received' check (status in ('received', 'completed')),
  requested_at       timestamptz not null default now(),
  completed_at       timestamptz
);

-- Row-Level Security

alter table public.workspaces enable row level security;
alter table public.workspace_members enable row level security;
alter table public.audit_logs enable row level security;
alter table public.connected_accounts enable row level security;
alter table public.channel_credentials enable row level security;
alter table public.oauth_states enable row level security;
alter table public.pending_connections enable row level security;
alter table public.data_deletion_requests enable row level security;

-- Supabase grants broad default privileges on new public tables. Start from zero.
revoke all on
  public.workspaces, public.workspace_members, public.audit_logs,
  public.connected_accounts, public.channel_credentials, public.oauth_states,
  public.pending_connections, public.data_deletion_requests
from public, anon, authenticated;

grant select on public.workspaces, public.workspace_members, public.audit_logs,
  public.connected_accounts to authenticated;
grant update (name) on public.workspaces to authenticated;

grant all on
  public.workspaces, public.workspace_members, public.audit_logs,
  public.connected_accounts, public.channel_credentials, public.oauth_states,
  public.pending_connections, public.data_deletion_requests
to service_role;

create policy workspaces_select on public.workspaces
  for select to authenticated
  using (private.is_member(id));

create policy workspaces_update_admin on public.workspaces
  for update to authenticated
  using (private.member_role(id) = 'admin')
  with check (private.member_role(id) = 'admin');

create policy members_select on public.workspace_members
  for select to authenticated
  using (private.is_member(workspace_id));

create policy audit_logs_select_admin on public.audit_logs
  for select to authenticated
  using (private.member_role(workspace_id) = 'admin');

create policy connected_accounts_select on public.connected_accounts
  for select to authenticated
  using (private.is_member(workspace_id));

-- Server-only tables: RLS enabled, no policies, no client grants.

-- Workspace RPCs

create function public.create_workspace(p_name text) returns uuid
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_uid uuid := auth.uid();
  v_workspace_id uuid;
begin
  if v_uid is null then
    raise exception 'not_authenticated' using errcode = '28000';
  end if;
  if char_length(btrim(coalesce(p_name, ''))) not between 2 and 80 then
    raise exception 'invalid_workspace_name' using errcode = '22023';
  end if;

  insert into public.workspaces (name, created_by)
  values (btrim(p_name), v_uid)
  returning id into v_workspace_id;

  insert into public.workspace_members (workspace_id, user_id, role, display_name, email)
  select v_workspace_id, u.id, 'admin',
         coalesce(u.raw_user_meta_data ->> 'full_name', u.raw_user_meta_data ->> 'name', ''),
         coalesce(u.email, '')
  from auth.users u
  where u.id = v_uid;

  perform private.audit(v_workspace_id, 'workspace.created', v_workspace_id::text);
  return v_workspace_id;
end;
$$;

-- Adds a registered user or changes their role. Admin only.
create function public.set_workspace_member(
  p_workspace_id uuid,
  p_email text,
  p_role public.workspace_role
) returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_target uuid;
  v_current public.workspace_role;
begin
  if private.member_role(p_workspace_id) is distinct from 'admin' then
    raise exception 'forbidden' using errcode = '42501';
  end if;

  select u.id into v_target from auth.users u where lower(u.email) = lower(btrim(p_email));
  if v_target is null then
    raise exception 'user_not_registered' using errcode = 'P0002';
  end if;

  select m.role into v_current
  from public.workspace_members m
  where m.workspace_id = p_workspace_id and m.user_id = v_target
  for update;

  if v_current = 'admin' and p_role <> 'admin' and (
    select count(*) from public.workspace_members m
    where m.workspace_id = p_workspace_id and m.role = 'admin'
  ) = 1 then
    raise exception 'last_admin' using errcode = '23514';
  end if;

  insert into public.workspace_members (workspace_id, user_id, role, display_name, email)
  select p_workspace_id, u.id, p_role,
         coalesce(u.raw_user_meta_data ->> 'full_name', u.raw_user_meta_data ->> 'name', ''),
         coalesce(u.email, '')
  from auth.users u
  where u.id = v_target
  on conflict (workspace_id, user_id) do update set role = excluded.role;

  perform private.audit(p_workspace_id, 'member.role_set', v_target::text,
    jsonb_build_object('role', p_role));
end;
$$;

create function public.remove_workspace_member(p_workspace_id uuid, p_user_id uuid) returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_role public.workspace_role;
begin
  if private.member_role(p_workspace_id) is distinct from 'admin' then
    raise exception 'forbidden' using errcode = '42501';
  end if;

  select m.role into v_role
  from public.workspace_members m
  where m.workspace_id = p_workspace_id and m.user_id = p_user_id
  for update;

  if v_role is null then
    raise exception 'member_not_found' using errcode = 'P0002';
  end if;
  if v_role = 'admin' and (
    select count(*) from public.workspace_members m
    where m.workspace_id = p_workspace_id and m.role = 'admin'
  ) = 1 then
    raise exception 'last_admin' using errcode = '23514';
  end if;

  delete from public.workspace_members
  where workspace_id = p_workspace_id and user_id = p_user_id;

  perform private.audit(p_workspace_id, 'member.removed', p_user_id::text);
end;
$$;

-- Function privileges (Supabase grants EXECUTE to PUBLIC by default)

revoke all on all functions in schema private from public, anon;
grant execute on function private.member_role(uuid), private.is_member(uuid) to authenticated;
revoke execute on function private.audit(uuid, text, text, jsonb), private.touch_updated_at() from authenticated;

revoke all on function public.create_workspace(text) from public, anon;
revoke all on function public.set_workspace_member(uuid, text, public.workspace_role) from public, anon;
revoke all on function public.remove_workspace_member(uuid, uuid) from public, anon;
grant execute on function public.create_workspace(text) to authenticated;
grant execute on function public.set_workspace_member(uuid, text, public.workspace_role) to authenticated;
grant execute on function public.remove_workspace_member(uuid, uuid) to authenticated;
