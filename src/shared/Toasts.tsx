import { useApp } from '../state/store';

export function Toasts() {
  const toasts = useApp((s) => s.toasts);
  return (
    <div className="toasts" aria-live="polite">
      {toasts.map((t) => (
        <div key={t.id} className={`toast${t.error ? ' err' : ''}`}>{t.text}</div>
      ))}
    </div>
  );
}
