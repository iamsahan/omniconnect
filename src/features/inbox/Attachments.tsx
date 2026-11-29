import { Icon } from '../../components/Icon';
import type { Attachment } from '../../lib/types';

const LABELS: Record<Attachment['kind'], string> = {
  image: 'Photo',
  video: 'Video',
  audio: 'Audio',
  document: 'Document',
  sticker: 'Sticker',
};

const size = (bytes: number | null) =>
  bytes === null ? '' : bytes < 1024 * 1024 ? `${Math.max(1, Math.round(bytes / 1024))} KB` : `${(bytes / 1024 / 1024).toFixed(1)} MB`;

export function Attachments({ items, urls }: { items: Attachment[]; urls: Record<string, string> | undefined }) {
  return (
    <div className="attachments">
      {items.map((item, index) => {
        const url = item.path ? urls?.[item.path] : undefined;
        if (item.error || !item.path) {
          return (
            <div key={index} className="attachment-missing">
              <Icon name="alert" size={13} />
              {LABELS[item.kind]} {item.error === 'too_large' ? 'over 25 MB, open it on the platform' : 'could not be downloaded'}
            </div>
          );
        }
        if (!url) return <div key={index} className="attachment-loading">{LABELS[item.kind]}…</div>;

        switch (item.kind) {
          case 'image':
          case 'sticker':
            return (
              <a key={index} href={url} target="_blank" rel="noreferrer" className={item.kind === 'sticker' ? 'attachment-sticker' : 'attachment-image'}>
                <img src={url} alt={item.filename ?? LABELS[item.kind]} loading="lazy" />
              </a>
            );
          case 'video':
            return <video key={index} className="attachment-video" src={url} controls preload="metadata" />;
          case 'audio':
            return <audio key={index} className="attachment-audio" src={url} controls preload="metadata" />;
          default:
            return (
              <a key={index} href={url} target="_blank" rel="noreferrer" className="attachment-file">
                <Icon name="external" size={14} />
                <span className="truncate">{item.filename ?? 'Document'}</span>
                <span className="tiny muted">{size(item.size)}</span>
              </a>
            );
        }
      })}
    </div>
  );
}
