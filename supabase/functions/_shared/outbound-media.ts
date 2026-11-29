// Outbound attachment rules per platform (Meta documented limits); shared by send-reply and the web app.

export type Platform = 'facebook' | 'instagram' | 'whatsapp';
export type OutboundKind = 'image' | 'video' | 'audio' | 'document';

interface KindRule {
  types: string[] | 'any';
  maxBytes: number;
}

interface PlatformRule {
  kinds: Partial<Record<OutboundKind, KindRule>>;
  captionKinds: OutboundKind[]; // kinds that can carry text in the same message
}

const MB = 1024 * 1024;
const BUCKET_LIMIT = 25 * MB;

export const OUTBOUND_RULES: Record<Platform, PlatformRule> = {
  whatsapp: {
    kinds: {
      image: { types: ['image/jpeg', 'image/png'], maxBytes: 5 * MB },
      video: { types: ['video/mp4', 'video/3gpp'], maxBytes: 16 * MB },
      audio: { types: ['audio/aac', 'audio/mp4', 'audio/mpeg', 'audio/amr', 'audio/ogg'], maxBytes: 16 * MB },
      document: { types: 'any', maxBytes: BUCKET_LIMIT },
    },
    captionKinds: ['image', 'video', 'document'],
  },
  facebook: {
    kinds: {
      image: { types: ['image/jpeg', 'image/png', 'image/gif'], maxBytes: BUCKET_LIMIT },
      video: { types: ['video/mp4'], maxBytes: BUCKET_LIMIT },
      audio: { types: ['audio/mpeg', 'audio/mp4', 'audio/aac', 'audio/wav'], maxBytes: BUCKET_LIMIT },
      document: { types: 'any', maxBytes: BUCKET_LIMIT },
    },
    captionKinds: [],
  },
  instagram: {
    kinds: {
      image: { types: ['image/jpeg', 'image/png'], maxBytes: 8 * MB },
      video: { types: ['video/mp4'], maxBytes: BUCKET_LIMIT },
      audio: { types: ['audio/aac', 'audio/mp4', 'audio/wav', 'audio/mpeg'], maxBytes: BUCKET_LIMIT },
    },
    captionKinds: [],
  },
};

export function kindForMime(mime: string): OutboundKind {
  if (mime.startsWith('image/')) return 'image';
  if (mime.startsWith('video/')) return 'video';
  if (mime.startsWith('audio/')) return 'audio';
  return 'document';
}

const LABEL: Record<OutboundKind, string> = { image: 'Photos', video: 'Videos', audio: 'Audio files', document: 'Documents' };
const PLATFORM_LABEL: Record<Platform, string> = { whatsapp: 'WhatsApp', facebook: 'Messenger', instagram: 'Instagram' };

/** Returns a user-facing reason the file cannot be sent, or null when it is allowed. */
export function checkOutboundFile(
  platform: Platform,
  conversationKind: 'message' | 'comment',
  file: { mimeType: string; size: number },
  hasText: boolean,
): string | null {
  if (conversationKind === 'comment') return 'Comment replies can only contain text.';
  const kind = kindForMime(file.mimeType);
  const rule = OUTBOUND_RULES[platform].kinds[kind];
  if (!rule) return `${LABEL[kind]} cannot be sent on ${PLATFORM_LABEL[platform]}.`;
  if (rule.types !== 'any' && !rule.types.includes(file.mimeType)) {
    return `${PLATFORM_LABEL[platform]} does not accept this ${kind} format (${file.mimeType || 'unknown'}).`;
  }
  if (file.size > rule.maxBytes) {
    return `${LABEL[kind]} on ${PLATFORM_LABEL[platform]} must be ${Math.round(rule.maxBytes / MB)} MB or smaller.`;
  }
  if (file.size === 0) return 'The file is empty.';
  if (hasText && !OUTBOUND_RULES[platform].captionKinds.includes(kind)) {
    return `${PLATFORM_LABEL[platform]} cannot send text with this file. Send the file first, then the text.`;
  }
  return null;
}
