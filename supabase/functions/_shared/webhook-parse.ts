// Pure normalizer for Page, Instagram and WhatsApp webhook payloads.

export type Platform = 'facebook' | 'instagram' | 'whatsapp';

export type AttachmentKind = 'image' | 'video' | 'audio' | 'document' | 'sticker';

// Where to fetch the file: WhatsApp gives a media ID (authenticated download), Messenger/Instagram a temporary URL.
export interface InboundAttachment {
  kind: AttachmentKind;
  mediaId?: string;
  url?: string;
  mimeType?: string;
  filename?: string;
}

export interface MessageEvent {
  type: 'message';
  platform: Platform;
  /** Page ID, Instagram account ID or WhatsApp phone number ID: the connected asset. */
  accountExternalId: string;
  kind: 'message' | 'comment';
  threadId: string;
  customerId: string;
  customerName: string | null;
  externalMessageId: string;
  direction: 'inbound' | 'outbound';
  body: string;
  contentType: string;
  sentAt: string; // ISO 8601
  context: Record<string, string>;
  attachments: InboundAttachment[];
}

export interface StatusEvent {
  type: 'status';
  platform: 'whatsapp';
  accountExternalId: string;
  externalMessageId: string;
  status: 'sent' | 'delivered' | 'read' | 'failed';
  error: string | null;
}

export type NormalizedEvent = MessageEvent | StatusEvent;

// deno-lint-ignore no-explicit-any
type Json = any;

const toIso = (epoch: number | string | undefined, unit: 'ms' | 's'): string => {
  const value = Number(epoch);
  if (!Number.isFinite(value) || value <= 0) return new Date().toISOString();
  return new Date(unit === 's' ? value * 1000 : value).toISOString();
};

const MESSAGING_KINDS: Record<string, AttachmentKind> = { image: 'image', video: 'video', audio: 'audio', file: 'document' };

function messagingAttachments(attachments: Json): InboundAttachment[] {
  if (!Array.isArray(attachments)) return [];
  const result: InboundAttachment[] = [];
  for (const item of attachments) {
    const url = item?.payload?.url;
    if (typeof url !== 'string') continue;
    // Messenger stickers arrive as images carrying a sticker_id.
    const kind = item.payload.sticker_id ? 'sticker' : MESSAGING_KINDS[item.type];
    if (kind) result.push({ kind, url });
  }
  return result;
}

/** Messenger and Instagram Direct share the same `messaging` envelope. */
function parseMessaging(platform: 'facebook' | 'instagram', entry: Json): MessageEvent[] {
  const events: MessageEvent[] = [];
  for (const item of entry.messaging ?? []) {
    const message = item.message;
    if (!message?.mid || message.is_deleted) continue;
    const isEcho = message.is_echo === true;
    const customerId = String(isEcho ? item.recipient?.id : item.sender?.id ?? '');
    if (!customerId) continue;
    events.push({
      type: 'message',
      platform,
      accountExternalId: String(entry.id),
      kind: 'message',
      threadId: customerId,
      customerId,
      customerName: null,
      externalMessageId: String(message.mid),
      direction: isEcho ? 'outbound' : 'inbound',
      body: typeof message.text === 'string' ? message.text : '',
      contentType: message.text ? 'text' : messagingAttachments(message.attachments)[0]?.kind ?? message.attachments?.[0]?.type ?? 'text',
      sentAt: toIso(item.timestamp, 'ms'),
      context: {},
      attachments: messagingAttachments(message.attachments),
    });
  }
  return events;
}

function parsePageFeed(entry: Json): MessageEvent[] {
  const events: MessageEvent[] = [];
  for (const change of entry.changes ?? []) {
    const value = change.value ?? {};
    if (change.field !== 'feed' || value.item !== 'comment' || value.verb !== 'add' || !value.comment_id) continue;
    const pageId = String(entry.id);
    const fromId = String(value.from?.id ?? '');
    if (!fromId) continue;
    const isOwnReply = fromId === pageId;
    // Facebook nests one level: replies carry the top-level comment as parent_id.
    const isTopLevel = !value.parent_id || value.parent_id === value.post_id;
    const threadId = String(isTopLevel ? value.comment_id : value.parent_id);
    events.push({
      type: 'message',
      platform: 'facebook',
      accountExternalId: pageId,
      kind: 'comment',
      threadId,
      customerId: isOwnReply ? '' : fromId,
      customerName: isOwnReply ? null : value.from?.name ?? null,
      externalMessageId: String(value.comment_id),
      direction: isOwnReply ? 'outbound' : 'inbound',
      body: typeof value.message === 'string' ? value.message : '',
      contentType: value.photo ? 'image' : 'text',
      sentAt: toIso(value.created_time ?? entry.time, 's'),
      context: { post_id: String(value.post_id ?? '') },
      attachments: typeof value.photo === 'string' ? [{ kind: 'image', url: value.photo }] : [],
    });
  }
  return events;
}

function parseInstagramComments(entry: Json): MessageEvent[] {
  const events: MessageEvent[] = [];
  for (const change of entry.changes ?? []) {
    const value = change.value ?? {};
    if (change.field !== 'comments' || !value.id) continue;
    const accountId = String(entry.id);
    const fromId = String(value.from?.id ?? '');
    const isOwnReply = fromId === accountId;
    events.push({
      type: 'message',
      platform: 'instagram',
      accountExternalId: accountId,
      kind: 'comment',
      threadId: String(value.parent_id ?? value.id),
      customerId: isOwnReply ? '' : fromId,
      customerName: isOwnReply ? null : value.from?.username ?? null,
      externalMessageId: String(value.id),
      direction: isOwnReply ? 'outbound' : 'inbound',
      body: typeof value.text === 'string' ? value.text : '',
      contentType: 'text',
      sentAt: toIso(entry.time, 's'),
      context: { media_id: String(value.media?.id ?? '') },
      attachments: [],
    });
  }
  return events;
}

const WHATSAPP_KINDS: Record<string, AttachmentKind> = {
  image: 'image',
  video: 'video',
  audio: 'audio',
  document: 'document',
  sticker: 'sticker',
};

function parseWhatsApp(entry: Json): NormalizedEvent[] {
  const events: NormalizedEvent[] = [];
  for (const change of entry.changes ?? []) {
    const value = change.value ?? {};
    const phoneNumberId = value.metadata?.phone_number_id;
    if (change.field !== 'messages' || !phoneNumberId) continue;

    for (const message of value.messages ?? []) {
      if (!message.id || !message.from) continue;
      const contact = (value.contacts ?? []).find((c: Json) => c.wa_id === message.from);
      const type = String(message.type ?? 'unknown');
      const body = message.text?.body ?? message[type]?.caption ?? message.button?.text ?? message.interactive?.button_reply?.title ?? '';
      const media = message[type];
      const kind = WHATSAPP_KINDS[type];
      events.push({
        type: 'message',
        platform: 'whatsapp',
        accountExternalId: String(phoneNumberId),
        kind: 'message',
        threadId: String(message.from),
        customerId: String(message.from),
        customerName: contact?.profile?.name ?? null,
        externalMessageId: String(message.id),
        direction: 'inbound',
        body: String(body),
        contentType: type === 'audio' && media?.voice ? 'voice' : type,
        sentAt: toIso(message.timestamp, 's'),
        context: {},
        attachments: kind && media?.id
          ? [{ kind, mediaId: String(media.id), mimeType: media.mime_type, filename: media.filename }]
          : [],
      });
    }

    for (const status of value.statuses ?? []) {
      if (!status.id || !['sent', 'delivered', 'read', 'failed'].includes(status.status)) continue;
      events.push({
        type: 'status',
        platform: 'whatsapp',
        accountExternalId: String(phoneNumberId),
        externalMessageId: String(status.id),
        status: status.status,
        error: status.errors?.[0]
          ? `${status.errors[0].code}: ${status.errors[0].error_data?.details ?? status.errors[0].title ?? status.errors[0].message ?? 'Delivery failed'}`
          : null,
      });
    }
  }
  return events;
}

export function parseWebhook(payload: Json): NormalizedEvent[] {
  const entries: Json[] = Array.isArray(payload?.entry) ? payload.entry : [];
  switch (payload?.object) {
    case 'page':
      return entries.flatMap((entry) => [...parseMessaging('facebook', entry), ...parsePageFeed(entry)]);
    case 'instagram':
      return entries.flatMap((entry) => [...parseMessaging('instagram', entry), ...parseInstagramComments(entry)]);
    case 'whatsapp_business_account':
      return entries.flatMap(parseWhatsApp);
    default:
      return [];
  }
}
