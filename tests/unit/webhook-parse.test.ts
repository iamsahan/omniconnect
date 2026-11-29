import { describe, expect, it } from 'vitest';
import { parseWebhook } from '../../supabase/functions/_shared/webhook-parse';

describe('parseWebhook', () => {
  it('parses WhatsApp text messages and delivery statuses', () => {
    const events = parseWebhook({
      object: 'whatsapp_business_account',
      entry: [{
        id: 'WABA',
        changes: [{
          field: 'messages',
          value: {
            metadata: { phone_number_id: '555' },
            contacts: [{ wa_id: '94771234567', profile: { name: 'Nimal' } }],
            messages: [{ from: '94771234567', id: 'wamid.1', timestamp: '1764400000', type: 'text', text: { body: 'Hi' } }],
            statuses: [{ id: 'wamid.out', status: 'delivered' }],
          },
        }],
      }],
    });
    expect(events).toEqual([
      expect.objectContaining({
        type: 'message', platform: 'whatsapp', accountExternalId: '555', threadId: '94771234567',
        customerName: 'Nimal', externalMessageId: 'wamid.1', direction: 'inbound', body: 'Hi',
        sentAt: new Date(1764400000 * 1000).toISOString(),
      }),
      { type: 'status', platform: 'whatsapp', accountExternalId: '555', externalMessageId: 'wamid.out', status: 'delivered', error: null },
    ]);
  });

  it('keeps the reason for a failed WhatsApp delivery', () => {
    const [event] = parseWebhook({
      object: 'whatsapp_business_account',
      entry: [{ changes: [{ field: 'messages', value: {
        metadata: { phone_number_id: '555' },
        statuses: [{ id: 'wamid.x', status: 'failed', errors: [{ code: 131037, title: 'Display name approval needed', error_data: { details: 'Display name is not approved' } }] }],
      } }] }],
    });
    expect(event).toMatchObject({ type: 'status', status: 'failed', error: '131037: Display name is not approved' });
  });

  it('extracts WhatsApp media, voice notes and stickers by media ID', () => {
    const events = parseWebhook({
      object: 'whatsapp_business_account',
      entry: [{ changes: [{ field: 'messages', value: {
        metadata: { phone_number_id: '555' },
        messages: [
          { from: '94771', id: 'w1', timestamp: '1764400000', type: 'image', image: { id: 'MEDIA1', mime_type: 'image/jpeg', caption: 'Blue one?' } },
          { from: '94771', id: 'w2', timestamp: '1764400001', type: 'audio', audio: { id: 'MEDIA2', mime_type: 'audio/ogg', voice: true } },
          { from: '94771', id: 'w3', timestamp: '1764400002', type: 'document', document: { id: 'MEDIA3', mime_type: 'application/pdf', filename: 'invoice.pdf' } },
          { from: '94771', id: 'w4', timestamp: '1764400003', type: 'sticker', sticker: { id: 'MEDIA4', mime_type: 'image/webp' } },
        ],
      } }] }],
    });
    expect(events).toMatchObject([
      { body: 'Blue one?', contentType: 'image', attachments: [{ kind: 'image', mediaId: 'MEDIA1', mimeType: 'image/jpeg' }] },
      { body: '', contentType: 'voice', attachments: [{ kind: 'audio', mediaId: 'MEDIA2' }] },
      { attachments: [{ kind: 'document', mediaId: 'MEDIA3', filename: 'invoice.pdf' }] },
      { contentType: 'sticker', attachments: [{ kind: 'sticker', mediaId: 'MEDIA4' }] },
    ]);
  });

  it('extracts Messenger attachments and recognises stickers', () => {
    const [event] = parseWebhook({
      object: 'page',
      entry: [{ id: 'PAGE', messaging: [{ sender: { id: 'PSID' }, recipient: { id: 'PAGE' }, timestamp: 1764400000000, message: {
        mid: 'm9',
        attachments: [
          { type: 'image', payload: { url: 'https://scontent.xx.fbcdn.net/a.jpg' } },
          { type: 'image', payload: { url: 'https://scontent.xx.fbcdn.net/s.png', sticker_id: 369239263222822 } },
          { type: 'fallback', payload: { title: 'link' } },
        ],
      } }] }],
    });
    expect(event).toMatchObject({
      contentType: 'image',
      attachments: [
        { kind: 'image', url: 'https://scontent.xx.fbcdn.net/a.jpg' },
        { kind: 'sticker', url: 'https://scontent.xx.fbcdn.net/s.png' },
      ],
    });
  });

  it('parses Messenger messages and treats echoes as outbound to the customer', () => {
    const events = parseWebhook({
      object: 'page',
      entry: [{
        id: 'PAGE',
        messaging: [
          { sender: { id: 'PSID' }, recipient: { id: 'PAGE' }, timestamp: 1764400000000, message: { mid: 'm1', text: 'Price?' } },
          { sender: { id: 'PAGE' }, recipient: { id: 'PSID' }, timestamp: 1764400001000, message: { mid: 'm2', text: 'LKR 2500', is_echo: true } },
        ],
      }],
    });
    expect(events.map((e) => e.type === 'message' && [e.threadId, e.direction])).toEqual([
      ['PSID', 'inbound'],
      ['PSID', 'outbound'],
    ]);
  });

  it('threads Facebook comment replies under the top-level comment', () => {
    const events = parseWebhook({
      object: 'page',
      entry: [{
        id: 'PAGE',
        time: 1764400000,
        changes: [
          { field: 'feed', value: { item: 'comment', verb: 'add', comment_id: 'C1', post_id: 'P1', parent_id: 'P1', from: { id: 'U1', name: 'Kamal' }, message: 'Nice' } },
          { field: 'feed', value: { item: 'comment', verb: 'add', comment_id: 'C2', post_id: 'P1', parent_id: 'C1', from: { id: 'PAGE' }, message: 'Thanks' } },
          { field: 'feed', value: { item: 'comment', verb: 'remove', comment_id: 'C3', post_id: 'P1', from: { id: 'U2' } } },
        ],
      }],
    });
    expect(events).toHaveLength(2);
    expect(events[0]).toMatchObject({ kind: 'comment', threadId: 'C1', direction: 'inbound', customerName: 'Kamal' });
    expect(events[1]).toMatchObject({ kind: 'comment', threadId: 'C1', direction: 'outbound' });
  });

  it('parses Instagram comments and DMs', () => {
    const events = parseWebhook({
      object: 'instagram',
      entry: [{
        id: 'IG',
        time: 1764400000,
        changes: [{ field: 'comments', value: { id: 'IC1', text: 'Love it', from: { id: 'IGU', username: 'nadee' }, media: { id: 'M1' } } }],
        messaging: [{ sender: { id: 'IGSID' }, recipient: { id: 'IG' }, timestamp: 1764400000000, message: { mid: 'igm1', text: 'Hello' } }],
      }],
    });
    expect(events).toEqual([
      expect.objectContaining({ kind: 'message', platform: 'instagram', threadId: 'IGSID' }),
      expect.objectContaining({ kind: 'comment', threadId: 'IC1', customerName: 'nadee', context: { media_id: 'M1' } }),
    ]);
  });

  it('ignores unknown objects and malformed payloads', () => {
    expect(parseWebhook({ object: 'user', entry: [] })).toEqual([]);
    expect(parseWebhook(null)).toEqual([]);
    expect(parseWebhook({ object: 'page', entry: [{ id: 'P', messaging: [{ message: {} }] }] })).toEqual([]);
  });
});
