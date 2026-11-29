// Copies inbound Meta media into the private message-media bucket.

import { graph } from './config.ts';
import { log } from './http.ts';
import { adminClient } from './supabase.ts';
import type { InboundAttachment } from './webhook-parse.ts';

const MAX_BYTES = 25 * 1024 * 1024;
// Messenger/Instagram URLs are fetched only from Meta's own CDNs (prevents fetching arbitrary hosts).
const ALLOWED_HOSTS = ['fbcdn.net', 'fbsbx.com', 'cdninstagram.com', 'facebook.com', 'whatsapp.net'];

export interface StoredAttachment {
  kind: InboundAttachment['kind'];
  path: string | null;
  mime_type: string | null;
  filename: string | null;
  size: number | null;
  error?: 'too_large' | 'unavailable';
}

const EXTENSIONS: Record<string, string> = {
  'image/jpeg': 'jpg', 'image/png': 'png', 'image/webp': 'webp', 'image/gif': 'gif',
  'video/mp4': 'mp4', 'video/3gpp': '3gp', 'audio/ogg': 'ogg', 'audio/mpeg': 'mp3', 'audio/mp4': 'm4a', 'audio/aac': 'aac', 'audio/amr': 'amr',
  'application/pdf': 'pdf',
};

function allowedHost(url: string): boolean {
  try {
    const { protocol, hostname } = new URL(url);
    return protocol === 'https:' && ALLOWED_HOSTS.some((h) => hostname === h || hostname.endsWith(`.${h}`));
  } catch {
    return false;
  }
}

async function readCapped(response: Response): Promise<Uint8Array | null> {
  if (Number(response.headers.get('content-length') ?? 0) > MAX_BYTES) {
    await response.body?.cancel();
    return null;
  }
  const reader = response.body!.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.length;
    if (total > MAX_BYTES) {
      await reader.cancel();
      return null;
    }
    chunks.push(value);
  }
  const bytes = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, offset);
    offset += chunk.length;
  }
  return bytes;
}

async function download(attachment: InboundAttachment, token: string): Promise<{ bytes: Uint8Array | null; mime: string | null }> {
  let url = attachment.url;
  let headers: HeadersInit = {};
  let mime = attachment.mimeType ?? null;

  if (attachment.mediaId) {
    // WhatsApp: resolve the media ID to a short-lived URL that needs the same token.
    const meta = await graph().get<{ url: string; mime_type?: string; file_size?: number }>(attachment.mediaId, token);
    if ((meta.file_size ?? 0) > MAX_BYTES) return { bytes: null, mime: meta.mime_type ?? mime };
    url = meta.url;
    mime = meta.mime_type ?? mime;
    headers = { Authorization: `Bearer ${token}` };
  }
  if (!url || !allowedHost(url)) throw new Error('Media URL is missing or not a Meta host');

  const response = await fetch(url, { headers, redirect: 'follow', signal: AbortSignal.timeout(15_000) });
  if (!response.ok || !response.body) throw new Error(`Media download failed (${response.status})`);
  if (response.url && !allowedHost(response.url)) {
    await response.body.cancel();
    throw new Error('Media redirected outside Meta hosts');
  }
  return { bytes: await readCapped(response), mime: mime ?? response.headers.get('content-type')?.split(';')[0] ?? null };
}

/** Never throws: a failed download is recorded on the attachment so the message itself still arrives. */
export async function storeAttachments(
  attachments: InboundAttachment[],
  target: { workspaceId: string; conversationId: string; messageId: string },
  token: string,
): Promise<StoredAttachment[]> {
  const stored: StoredAttachment[] = [];
  for (const [index, attachment] of attachments.entries()) {
    const base = { kind: attachment.kind, filename: attachment.filename ?? null };
    try {
      const { bytes, mime } = await download(attachment, token);
      if (!bytes) {
        stored.push({ ...base, path: null, mime_type: mime, size: null, error: 'too_large' });
        continue;
      }
      const extension = (mime && EXTENSIONS[mime]) ?? attachment.filename?.split('.').pop()?.toLowerCase().replace(/[^a-z0-9]/g, '') ?? 'bin';
      const path = `${target.workspaceId}/${target.conversationId}/${target.messageId}-${index}.${extension}`;
      const { error } = await adminClient().storage.from('message-media').upload(path, bytes, {
        contentType: mime ?? 'application/octet-stream',
        upsert: true,
      });
      if (error) throw new Error(`Storage upload failed: ${error.message}`);
      stored.push({ ...base, path, mime_type: mime, size: bytes.length });
    } catch (error) {
      log('warn', 'media.store_failed', { kind: attachment.kind, error: error instanceof Error ? error.message : String(error) });
      stored.push({ ...base, path: null, mime_type: attachment.mimeType ?? null, size: null, error: 'unavailable' });
    }
  }
  return stored;
}
