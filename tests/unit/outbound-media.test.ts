import { describe, expect, it } from 'vitest';
import { checkOutboundFile, kindForMime } from '../../supabase/functions/_shared/outbound-media';

const MB = 1024 * 1024;

describe('checkOutboundFile', () => {
  it('allows a WhatsApp photo with a caption', () => {
    expect(checkOutboundFile('whatsapp', 'message', { mimeType: 'image/jpeg', size: 2 * MB }, true)).toBeNull();
  });

  it('enforces per-platform size limits', () => {
    expect(checkOutboundFile('whatsapp', 'message', { mimeType: 'image/png', size: 6 * MB }, false)).toMatch(/5 MB/);
    expect(checkOutboundFile('instagram', 'message', { mimeType: 'image/jpeg', size: 9 * MB }, false)).toMatch(/8 MB/);
    expect(checkOutboundFile('facebook', 'message', { mimeType: 'image/jpeg', size: 9 * MB }, false)).toBeNull();
  });

  it('rejects unsupported formats and kinds', () => {
    expect(checkOutboundFile('whatsapp', 'message', { mimeType: 'image/webp', size: MB }, false)).toMatch(/format/);
    expect(checkOutboundFile('instagram', 'message', { mimeType: 'application/pdf', size: MB }, false)).toMatch(/cannot be sent on Instagram/);
  });

  it('requires text to be sent separately where captions are not supported', () => {
    expect(checkOutboundFile('facebook', 'message', { mimeType: 'image/jpeg', size: MB }, true)).toMatch(/Send the file first/);
    expect(checkOutboundFile('whatsapp', 'message', { mimeType: 'audio/ogg', size: MB }, true)).toMatch(/Send the file first/);
  });

  it('never allows files on comment replies', () => {
    expect(checkOutboundFile('facebook', 'comment', { mimeType: 'image/jpeg', size: MB }, false)).toMatch(/only contain text/);
  });

  it('maps MIME types to kinds', () => {
    expect([kindForMime('image/png'), kindForMime('video/mp4'), kindForMime('audio/ogg'), kindForMime('application/pdf')]).toEqual([
      'image', 'video', 'audio', 'document',
    ]);
  });
});
