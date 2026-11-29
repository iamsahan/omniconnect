import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { asAnon, asService, asUser, createDatabase, createUser, type Db } from './harness';

const ADMIN = '00000000-0000-4000-8000-000000000001';
const MARKETING = '00000000-0000-4000-8000-000000000002';
const AGENT = '00000000-0000-4000-8000-000000000003';
const AGENT_2 = '00000000-0000-4000-8000-000000000004';
const ANALYST = '00000000-0000-4000-8000-000000000005';
const OUTSIDER = '00000000-0000-4000-8000-000000000006';

let db: Db;
let workspaceId: string;
let accountId: string;
let openConversation: string; // unassigned, customer wrote 1 hour ago
let assignedConversation: string; // assigned to AGENT_2
let closedConversation: string; // customer wrote 25 hours ago

async function ingest(thread: string, messageId: string, hoursAgo: number, direction = 'inbound') {
  const rows = await asService<{ conversation_id: string; inserted: boolean }>(
    db,
    `select * from public.ingest_message(
       p_account_id => $1, p_kind => 'message', p_thread_id => $2, p_external_message_id => $3,
       p_direction => $4, p_body => 'hello', p_sent_at => now() - make_interval(hours => $5),
       p_customer_id => $2, p_customer_name => 'Customer')`,
    [accountId, thread, messageId, direction, hoursAgo],
  );
  return rows[0];
}

const uuid = () => crypto.randomUUID();

beforeAll(async () => {
  db = await createDatabase();
  for (const [id, email] of [
    [ADMIN, 'admin@test.dev'],
    [MARKETING, 'marketing@test.dev'],
    [AGENT, 'agent@test.dev'],
    [AGENT_2, 'agent2@test.dev'],
    [ANALYST, 'analyst@test.dev'],
    [OUTSIDER, 'outsider@test.dev'],
  ]) {
    await createUser(db, id, email);
  }

  const [ws] = await asUser<{ id: string }>(db, ADMIN, `select public.create_workspace('Acme Retail') as id`);
  workspaceId = ws.id;
  await asUser(db, OUTSIDER, `select public.create_workspace('Other Co')`);

  for (const [email, role] of [
    ['marketing@test.dev', 'marketing'],
    ['agent@test.dev', 'support_agent'],
    ['agent2@test.dev', 'support_agent'],
    ['analyst@test.dev', 'analyst'],
  ]) {
    await asUser(db, ADMIN, `select public.set_workspace_member($1, $2, $3::public.workspace_role)`, [
      workspaceId,
      email,
      role,
    ]);
  }

  const [account] = await asService<{ id: string }>(
    db,
    `insert into public.connected_accounts (workspace_id, platform, external_id, display_name, connection_mode)
     values ($1, 'whatsapp', '1234567890', 'Acme WhatsApp', 'sandbox') returning id`,
    [workspaceId],
  );
  accountId = account.id;
  await asService(
    db,
    `insert into public.channel_credentials (account_id, workspace_id, token_type, encrypted_token)
     values ($1, $2, 'system_user', 'v1.iv.ciphertext')`,
    [accountId, workspaceId],
  );

  openConversation = (await ingest('94770000001', 'wamid.open.1', 1)).conversation_id;
  assignedConversation = (await ingest('94770000002', 'wamid.assigned.1', 1)).conversation_id;
  closedConversation = (await ingest('94770000003', 'wamid.closed.1', 25)).conversation_id;
  await asUser(db, ADMIN, `select public.assign_conversation($1, $2)`, [assignedConversation, AGENT_2]);
}, 60_000);

afterAll(async () => {
  await db?.close();
});

describe('tenant isolation', () => {
  it('hides other workspaces from outsiders', async () => {
    expect(await asUser(db, OUTSIDER, `select id from public.workspaces where id = $1`, [workspaceId])).toHaveLength(0);
    expect(await asUser(db, OUTSIDER, `select id from public.connected_accounts`)).toHaveLength(0);
    expect(await asUser(db, OUTSIDER, `select id from public.conversations`)).toHaveLength(0);
    expect(await asUser(db, OUTSIDER, `select id from public.messages`)).toHaveLength(0);
  });

  it('gives anon no access at all', async () => {
    await expect(asAnon(db, `select * from public.workspaces`)).rejects.toThrow(/permission denied/);
    await expect(asAnon(db, `select * from public.conversations`)).rejects.toThrow(/permission denied/);
  });

  it('blocks every client role from server-only tables', async () => {
    for (const user of [ADMIN, MARKETING, AGENT, ANALYST]) {
      for (const table of ['channel_credentials', 'oauth_states', 'pending_connections', 'webhook_events', 'data_deletion_requests']) {
        await expect(asUser(db, user, `select * from public.${table}`)).rejects.toThrow(/permission denied/);
      }
    }
  });

  it('blocks direct writes to inbox tables', async () => {
    await expect(
      asUser(db, ADMIN, `update public.conversations set status = 'resolved' where id = $1`, [openConversation]),
    ).rejects.toThrow(/permission denied/);
    await expect(
      asUser(db, ADMIN, `delete from public.messages where conversation_id = $1`, [openConversation]),
    ).rejects.toThrow(/permission denied/);
  });

  it('blocks service-only RPCs from clients', async () => {
    await expect(
      asUser(db, ADMIN, `select public.complete_send($1, 'sent', 'x')`, [uuid()]),
    ).rejects.toThrow(/permission denied/);
    await expect(
      asUser(
        db,
        ADMIN,
        `select public.ingest_message($1, 'message', 't', 'm', 'inbound', 'x', now())`,
        [accountId],
      ),
    ).rejects.toThrow(/permission denied/);
  });
});

describe('role scoping', () => {
  it('lets support agents see only unassigned and their own conversations', async () => {
    const agentIds = (await asUser<{ id: string }>(db, AGENT, `select id from public.conversations`)).map((r) => r.id);
    expect(agentIds).toContain(openConversation);
    expect(agentIds).not.toContain(assignedConversation);

    const hiddenMessages = await asUser(db, AGENT, `select id from public.messages where conversation_id = $1`, [
      assignedConversation,
    ]);
    expect(hiddenMessages).toHaveLength(0);

    const agent2Ids = (await asUser<{ id: string }>(db, AGENT_2, `select id from public.conversations`)).map((r) => r.id);
    expect(agent2Ids).toContain(assignedConversation);
  });

  it('lets analysts read everything but change nothing', async () => {
    expect(await asUser(db, ANALYST, `select id from public.conversations`)).toHaveLength(3);
    await expect(
      asUser(db, ANALYST, `select public.begin_send($1, $2, 'hi')`, [uuid(), openConversation]),
    ).rejects.toThrow(/forbidden/);
    await expect(
      asUser(db, ANALYST, `select public.assign_conversation($1, $2)`, [openConversation, ANALYST]),
    ).rejects.toThrow(/forbidden/);
  });

  it('restricts audit logs and workspace renames to admins', async () => {
    expect(await asUser(db, MARKETING, `select id from public.audit_logs`)).toHaveLength(0);
    expect((await asUser(db, ADMIN, `select id from public.audit_logs`)).length).toBeGreaterThan(0);

    await asUser(db, MARKETING, `update public.workspaces set name = 'Hijacked' where id = $1`, [workspaceId]);
    const [ws] = await asUser<{ name: string }>(db, ADMIN, `select name from public.workspaces where id = $1`, [workspaceId]);
    expect(ws.name).toBe('Acme Retail');
  });

  it('protects the last admin', async () => {
    await expect(
      asUser(db, ADMIN, `select public.set_workspace_member($1, 'admin@test.dev', 'analyst')`, [workspaceId]),
    ).rejects.toThrow(/last_admin/);
    await expect(
      asUser(db, ADMIN, `select public.remove_workspace_member($1, $2)`, [workspaceId, ADMIN]),
    ).rejects.toThrow(/last_admin/);
  });

  it('lets an agent claim an unassigned conversation, but not steal one', async () => {
    await expect(
      asUser(db, AGENT, `select public.begin_send($1, $2, 'hi')`, [uuid(), openConversation]),
    ).rejects.toThrow(/forbidden/);
    await expect(
      asUser(db, AGENT, `select public.assign_conversation($1, $2)`, [assignedConversation, AGENT]),
    ).rejects.toThrow(/forbidden/);

    await asUser(db, AGENT, `select public.assign_conversation($1, $2)`, [openConversation, AGENT]);
    const [result] = await asUser<{ r: { status: string } }>(db, AGENT, `select public.begin_send($1, $2, 'hi') as r`, [
      uuid(),
      openConversation,
    ]);
    expect(result.r.status).toBe('sending');
  });
});

describe('ingestion idempotency', () => {
  it('ignores duplicate webhook deliveries', async () => {
    const first = await ingest('94770000009', 'wamid.dup.1', 0);
    const second = await ingest('94770000009', 'wamid.dup.1', 0);
    expect(first.inserted).toBe(true);
    expect(second.inserted).toBe(false);

    const [conversation] = await asService<{ unread_count: number }>(
      db,
      `select unread_count from public.conversations where id = $1`,
      [first.conversation_id],
    );
    expect(conversation.unread_count).toBe(1);
    const messages = await asService(db, `select id from public.messages where external_message_id = 'wamid.dup.1'`);
    expect(messages).toHaveLength(1);
  });

  it('attaches the operation to an echo that arrived before the send completed', async () => {
    const conversation = (await ingest('94770000010', 'wamid.echo.in', 0)).conversation_id;
    const op = uuid();
    await asUser(db, MARKETING, `select public.begin_send($1, $2, 'thanks')`, [op, conversation]);

    await ingest('94770000010', 'wamid.echo.out', 0, 'outbound'); // echo first
    await asService(db, `select public.complete_send($1, 'sent', 'wamid.echo.out')`, [op]);

    const rows = await asService<{ operation_id: string }>(
      db,
      `select operation_id from public.messages where external_message_id = 'wamid.echo.out'`,
    );
    expect(rows).toHaveLength(1);
    expect(rows[0].operation_id).toBe(op);
  });
});

describe('reply safety', () => {
  it('enforces the 24-hour customer service window', async () => {
    await expect(
      asUser(db, MARKETING, `select public.begin_send($1, $2, 'late reply')`, [uuid(), closedConversation]),
    ).rejects.toThrow(/reply_window_closed/);
  });

  it('replays an operation instead of sending twice, and blocks while uncertain', async () => {
    const conversation = (await ingest('94770000020', 'wamid.safe.1', 0)).conversation_id;
    const op = uuid();
    const begin = (id: string) =>
      asUser<{ r: { status: string; replay: boolean } }>(db, MARKETING, `select public.begin_send($1, $2, 'hello') as r`, [
        id,
        conversation,
      ]).then((rows) => rows[0].r);

    expect(await begin(op)).toMatchObject({ status: 'sending', replay: false });
    expect(await begin(op)).toMatchObject({ status: 'sending', replay: true });
    expect(await begin(uuid())).toMatchObject({ status: 'blocked' });

    // Network timeout: outcome unknown.
    await asService(db, `select public.complete_send($1, 'uncertain', null, 'timeout')`, [op]);
    expect(await begin(op)).toMatchObject({ status: 'uncertain', replay: true });
    expect(await begin(uuid())).toMatchObject({ status: 'blocked' });

    // Agents cannot resolve; managers can after checking the platform.
    await expect(asUser(db, AGENT, `select public.resolve_uncertain_send($1, false)`, [op])).rejects.toThrow(/forbidden/);
    await asUser(db, MARKETING, `select public.resolve_uncertain_send($1, false)`, [op]);
    expect(await begin(uuid())).toMatchObject({ status: 'sending' });
  });

  it('turns a crashed in-flight send into uncertain after two minutes', async () => {
    const conversation = (await ingest('94770000030', 'wamid.stale.1', 0)).conversation_id;
    const op = uuid();
    await asUser(db, MARKETING, `select public.begin_send($1, $2, 'hello')`, [op, conversation]);
    await asService(db, `update public.send_operations set created_at = now() - interval '3 minutes' where id = $1`, [op]);

    const [r] = await asUser<{ r: { status: string } }>(db, MARKETING, `select public.begin_send($1, $2, 'again') as r`, [
      uuid(),
      conversation,
    ]);
    expect(r.r.status).toBe('blocked');
    const [stale] = await asService<{ status: string }>(db, `select status from public.send_operations where id = $1`, [op]);
    expect(stale.status).toBe('uncertain');
  });
});

describe('workspace overview', () => {
  type Overview = { status: { open: number; unassigned: number }; received: number; daily: unknown[]; attention: { id: string }[] };
  const overview = (user: string) =>
    asUser<{ o: Overview }>(db, user, `select public.workspace_overview($1, 14, 'Asia/Colombo') as o`, [workspaceId]).then((r) => r[0].o);

  it('returns a full daily series and respects RLS scoping per role', async () => {
    const admin = await overview(ADMIN);
    const agent2 = await overview(AGENT_2);
    expect(admin.daily).toHaveLength(14);
    expect(admin.received).toBeGreaterThan(agent2.received);
    expect(admin.status.open).toBeGreaterThan(agent2.status.open);
  });

  it('lists unanswered conversations whose window is still open', async () => {
    const admin = await overview(ADMIN);
    const ids = admin.attention.map((a) => a.id);
    expect(ids).not.toContain(closedConversation);
  });

  it('refuses outsiders', async () => {
    await expect(overview(OUTSIDER)).rejects.toThrow(/forbidden/);
  });
});

describe('outbound attachments', () => {
  it('sends a file without text and records it on the message', async () => {
    const conversation = (await ingest('94770000040', 'wamid.att.in', 0)).conversation_id;
    const op = uuid();
    const attachment = { kind: 'image', path: `${workspaceId}/${conversation}/out-${op}.jpg`, mime_type: 'image/jpeg', filename: 'shirt.jpg', size: 1200 };
    const [r] = await asUser<{ r: { status: string } }>(db, MARKETING, `select public.begin_send($1, $2, '', $3) as r`, [op, conversation, attachment]);
    expect(r.r.status).toBe('sending');

    await asService(db, `select public.complete_send($1, 'sent', 'wamid.att.out')`, [op]);
    const [m] = await asService<{ content_type: string; attachments: { path: string }[] }>(
      db,
      `select content_type, attachments from public.messages where external_message_id = 'wamid.att.out'`,
    );
    expect(m.content_type).toBe('image');
    expect(m.attachments[0].path).toBe(attachment.path);
  });

  it('rejects files outside the conversation folder and empty replies', async () => {
    const conversation = (await ingest('94770000041', 'wamid.att2.in', 0)).conversation_id;
    const foreign = { kind: 'image', path: `${workspaceId}/${openConversation}/out-x.jpg` };
    await expect(
      asUser(db, MARKETING, `select public.begin_send($1, $2, '', $3)`, [uuid(), conversation, foreign]),
    ).rejects.toThrow(/invalid_attachment/);
    await expect(asUser(db, MARKETING, `select public.begin_send($1, $2, '  ')`, [uuid(), conversation])).rejects.toThrow(/invalid_body/);
  });

  it('only lets people who can reply request uploads', async () => {
    const [admin] = await asUser<{ ok: boolean }>(db, ADMIN, `select public.can_reply_to($1) as ok`, [assignedConversation]);
    const [analyst] = await asUser<{ ok: boolean }>(db, ANALYST, `select public.can_reply_to($1) as ok`, [assignedConversation]);
    const [agent] = await asUser<{ ok: boolean }>(db, AGENT, `select public.can_reply_to($1) as ok`, [assignedConversation]);
    expect([admin.ok, analyst.ok, agent.ok]).toEqual([true, false, false]);
  });
});
