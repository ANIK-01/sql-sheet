import { useEffect, useMemo, useRef, useState } from 'react';
import { Icon } from './Icon';

const pad = (n: number) => String(n).padStart(2, '0');
const DAYS = ['Su', 'Mo', 'Tu', 'We', 'Th', 'Fr', 'Sa'];
const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];

/** "2026-12-08" or "2026-12-08 11:30:00" into its parts. */
function parse(v: string) {
  const m = /^(\d{4})-(\d{2})-(\d{2})(?:[ T](\d{2}):(\d{2})(?::(\d{2}))?)?/.exec(v.trim());
  if (!m) return null;
  return { y: +m[1], mo: +m[2] - 1, d: +m[3], time: m[4] ? `${m[4]}:${m[5]}:${m[6] ?? '00'}` : null };
}
const nowTime = () => {
  const n = new Date();
  return `${pad(n.getHours())}:${pad(n.getMinutes())}:${pad(n.getSeconds())}`;
};
const TIME = /^([01]\d|2[0-3]):[0-5]\d(:[0-5]\d)?$/;

/** A month calendar under a field. Picking a day fills in YYYY-MM-DD, plus the time
 *  (HH:MM:SS) for date-and-time columns. Esc or a click elsewhere closes it. */
export function DatePicker({ value, withTime, anchor, onPick, onClose }: {
  value: string;
  withTime: boolean;
  anchor: DOMRect;
  onPick: (v: string) => void;
  onClose: () => void;
}) {
  const start = parse(value);
  const today = new Date();
  const [view, setView] = useState({ y: start?.y ?? today.getFullYear(), mo: start?.mo ?? today.getMonth() });
  const [time, setTime] = useState(start?.time ?? '00:00:00');
  const ref = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const away = (e: MouseEvent) => !ref.current?.contains(e.target as Node) && onClose();
    const key = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.stopPropagation();
        onClose();
      }
    };
    window.addEventListener('mousedown', away);
    window.addEventListener('keydown', key, true);
    return () => {
      window.removeEventListener('mousedown', away);
      window.removeEventListener('keydown', key, true);
    };
  }, [onClose]);

  const cells = useMemo(() => {
    const first = new Date(view.y, view.mo, 1).getDay();
    const count = new Date(view.y, view.mo + 1, 0).getDate();
    return [...Array(first).fill(null), ...Array.from({ length: count }, (_, i) => i + 1)];
  }, [view]);

  const timeOk = !withTime || TIME.test(time);
  const pick = (y: number, mo: number, d: number, t = time) => {
    if (!timeOk) return;
    const date = `${y}-${pad(mo + 1)}-${pad(d)}`;
    onPick(withTime ? `${date} ${t.length === 5 ? `${t}:00` : t}` : date);
  };
  const move = (by: number) => setView((v) => {
    const m = v.mo + by;
    return { y: v.y + Math.floor(m / 12), mo: ((m % 12) + 12) % 12 };
  });
  const isSel = (d: number) => start && start.y === view.y && start.mo === view.mo && start.d === d;
  const isToday = (d: number) => today.getFullYear() === view.y && today.getMonth() === view.mo && today.getDate() === d;
  const top = Math.min(anchor.bottom + 4, window.innerHeight - (withTime ? 330 : 290));
  const left = Math.min(anchor.right - 252, window.innerWidth - 262);

  return (
    <div className="datepicker" ref={ref} style={{ top, left: Math.max(8, left) }} role="dialog" aria-label="Choose a date" data-testid="datepicker">
      <div className="dp-head">
        <button onClick={() => move(-1)} aria-label="Previous month">‹</button>
        <b>{MONTHS[view.mo]} {view.y}</b>
        <button onClick={() => move(1)} aria-label="Next month">›</button>
      </div>
      <div className="dp-grid">
        {DAYS.map((d) => <span key={d} className="dp-dow">{d}</span>)}
        {cells.map((d, i) =>
          d === null ? <span key={`e${i}`} /> : (
            <button key={d} className={`${isSel(d) ? 'sel' : ''}${isToday(d) ? ' today' : ''}`} onClick={() => pick(view.y, view.mo, d)} data-testid={`dp-day-${d}`}>
              {d}
            </button>
          ),
        )}
      </div>
      {withTime && (
        <label className={`dp-time${timeOk ? '' : ' bad'}`}>
          <span>Time</span>
          <input value={time} onChange={(e) => setTime(e.target.value)} placeholder="11:30:00" spellCheck={false} data-testid="dp-time" />
        </label>
      )}
      <div className="dp-foot">
        <button
          className="link small"
          onClick={() => {
            const t = nowTime();
            setTime(t);
            pick(today.getFullYear(), today.getMonth(), today.getDate(), t);
          }}
          data-testid="dp-now"
        >
          {withTime ? 'Now' : 'Today'}
        </button>
        {!timeOk && <span className="dp-hint">Time as HH:MM:SS</span>}
      </div>
    </div>
  );
}

/** The small calendar button inside a date field. */
export function CalendarButton({ onClick }: { onClick: (r: DOMRect) => void }) {
  return (
    <button
      type="button"
      className="cal-btn"
      title="Pick a date"
      aria-label="Pick a date"
      onClick={(e) => onClick((e.currentTarget.parentElement as HTMLElement).getBoundingClientRect())}
      data-testid="cal-btn"
    >
      <Icon name="calendar" size={15} />
    </button>
  );
}
