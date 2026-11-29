// Global toast store: callable from anywhere (components, mutation cache), rendered by <Toaster />.

export type ToastKind = 'success' | 'error' | 'warning' | 'info';

export interface Toast {
  id: number;
  kind: ToastKind;
  title: string;
  description?: string;
  duration: number;
}

type Listener = (toasts: Toast[]) => void;

const MAX_VISIBLE = 4;
let toasts: Toast[] = [];
let nextId = 1;
const listeners = new Set<Listener>();

const emit = () => listeners.forEach((listener) => listener(toasts));

export function subscribe(listener: Listener): () => void {
  listeners.add(listener);
  listener(toasts);
  return () => listeners.delete(listener);
}

export function dismiss(id: number): void {
  toasts = toasts.filter((t) => t.id !== id);
  emit();
}

function push(kind: ToastKind, title: string, description?: string): number {
  // Collapse an identical toast that is already showing instead of stacking duplicates.
  const duplicate = toasts.find((t) => t.kind === kind && t.title === title && t.description === description);
  if (duplicate) return duplicate.id;
  const id = nextId++;
  toasts = [...toasts, { id, kind, title, description, duration: kind === 'error' ? 8000 : 5000 }].slice(-MAX_VISIBLE);
  emit();
  return id;
}

export const toast = {
  success: (title: string, description?: string) => push('success', title, description),
  error: (title: string, description?: string) => push('error', title, description),
  warning: (title: string, description?: string) => push('warning', title, description),
  info: (title: string, description?: string) => push('info', title, description),
};
