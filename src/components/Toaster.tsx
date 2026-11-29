import { useEffect, useRef, useState } from 'react';
import { dismiss, subscribe, type Toast } from '../lib/toast';
import { Icon, type IconName } from './Icon';

const ICONS: Record<Toast['kind'], IconName> = { success: 'check', error: 'alert', warning: 'alert', info: 'info' };

function ToastItem({ item }: { item: Toast }) {
  const [leaving, setLeaving] = useState(false);
  const remaining = useRef(item.duration);
  const started = useRef(Date.now());
  const timer = useRef<number | undefined>(undefined);

  const close = () => {
    setLeaving(true);
    window.setTimeout(() => dismiss(item.id), 160);
  };

  const start = () => {
    started.current = Date.now();
    timer.current = window.setTimeout(close, remaining.current);
  };

  // Pause the countdown while hovered or focused so long messages can be read.
  const pause = () => {
    window.clearTimeout(timer.current);
    remaining.current -= Date.now() - started.current;
  };

  useEffect(() => {
    start();
    return () => window.clearTimeout(timer.current);
  }, []);

  return (
    <div
      className={`toast toast-${item.kind} ${leaving ? 'leaving' : ''}`}
      role={item.kind === 'error' ? 'alert' : 'status'}
      onMouseEnter={pause}
      onMouseLeave={start}
      onFocus={pause}
      onBlur={start}
    >
      <span className="toast-icon"><Icon name={ICONS[item.kind]} size={15} /></span>
      <div className="toast-body">
        <div className="toast-title">{item.title}</div>
        {item.description && <div className="toast-description">{item.description}</div>}
      </div>
      <button className="toast-close" onClick={close} aria-label="Dismiss notification">
        <Icon name="close" size={14} />
      </button>
    </div>
  );
}

export function Toaster() {
  const [items, setItems] = useState<Toast[]>([]);
  useEffect(() => subscribe(setItems), []);
  return (
    <div className="toaster" aria-live="polite" aria-relevant="additions">
      {items.map((item) => <ToastItem key={item.id} item={item} />)}
    </div>
  );
}
