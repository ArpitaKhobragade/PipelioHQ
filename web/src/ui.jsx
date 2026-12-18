import { createContext, useCallback, useContext, useEffect, useRef, useState } from 'react';
import { CheckCircle2, AlertTriangle, X, Inbox, Loader2 } from 'lucide-react';

// ---------- toasts ----------
const ToastCtx = createContext(() => {});
export const useToast = () => useContext(ToastCtx);
export function ToastProvider({ children }) {
  const [items, setItems] = useState([]);
  const push = useCallback((message, type = 'ok') => {
    const id = Math.random().toString(36).slice(2);
    setItems((x) => [...x, { id, message, type }]);
    setTimeout(() => setItems((x) => x.filter((t) => t.id !== id)), type === 'err' ? 7000 : 3800);
  }, []);
  return (
    <ToastCtx.Provider value={push}>
      {children}
      <div className="toasts" role="status" aria-live="polite">
        {items.map((t) => (
          <div key={t.id} className={`toast ${t.type}`}>
            {t.type === 'err' ? <AlertTriangle size={17} /> : <CheckCircle2 size={17} />}
            <span>{t.message}</span>
          </div>
        ))}
      </div>
    </ToastCtx.Provider>
  );
}

// ---------- small pieces ----------
export const Spinner = ({ size = 16 }) => <Loader2 size={size} className="spin" />;

export function Empty({ icon: Icon = Inbox, title, children, action }) {
  return (
    <div className="empty">
      <div className="art"><Icon size={24} /></div>
      <h3>{title}</h3>
      <p>{children}</p>
      {action}
    </div>
  );
}

export function Chip({ tone = '', children, title }) {
  return <span className={`chip ${tone}`} title={title}>{children}</span>;
}

export const STATUS_LABEL = { not_contacted: 'Not Contacted', queued: 'Queued', sent: 'Sent', skipped: 'Skipped', already_connected: 'Already Connected', already_pending: 'Already Pending' };
export const STATUS_TONE = { not_contacted: '', queued: 'info', sent: 'ok', skipped: 'warn', already_connected: 'brand', already_pending: 'brand' };
export const CATEGORY_LABEL = { founder: 'Founders', co_founder: 'Co-founders', executive: 'Executives', director: 'Directors', employee: 'Employees', hr: 'HR', recruiter: 'Recruiters', other: 'Other' };

export const StatusChip = ({ status }) => <Chip tone={STATUS_TONE[status]}>{STATUS_LABEL[status] || status}</Chip>;

export function fmtDate(d, withTime = false) {
  if (!d) return '—';
  const x = new Date(d);
  return x.toLocaleDateString(undefined, { day: 'numeric', month: 'short', year: 'numeric' }) + (withTime ? ' ' + x.toLocaleTimeString(undefined, { hour: '2-digit', minute: '2-digit' }) : '');
}
export function ago(d) {
  if (!d) return '';
  const s = Math.max(1, Math.round((Date.now() - new Date(d)) / 1000));
  if (s < 60) return `${s}s ago`;
  if (s < 3600) return `${Math.round(s / 60)}m ago`;
  if (s < 86400) return `${Math.round(s / 3600)}h ago`;
  return `${Math.round(s / 86400)}d ago`;
}
export const num = (n) => (n === null || n === undefined ? '—' : Number(n).toLocaleString());

export function useDebounced(value, ms = 300) {
  const [v, setV] = useState(value);
  useEffect(() => { const t = setTimeout(() => setV(value), ms); return () => clearTimeout(t); }, [value, ms]);
  return v;
}

// Poll a loader on an interval; always runs once on mount; pauses when the tab is hidden.
export function usePoll(fn, ms, deps = []) {
  const ref = useRef(fn);
  ref.current = fn;
  useEffect(() => {
    let alive = true, timer;
    const tick = async () => {
      if (!alive) return;
      if (!document.hidden) { try { await ref.current(); } catch { /* surfaced by callers */ } }
      if (alive) timer = setTimeout(tick, typeof ms === 'function' ? ms() : ms);
    };
    tick();
    return () => { alive = false; clearTimeout(timer); };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, deps);
}

export function Drawer({ title, subtitle, onClose, children, actions }) {
  useEffect(() => {
    const h = (e) => e.key === 'Escape' && onClose();
    window.addEventListener('keydown', h);
    return () => window.removeEventListener('keydown', h);
  }, [onClose]);
  return (
    <div className="overlay" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <aside className="drawer" role="dialog" aria-label={title}>
        <div className="drawer-head">
          <div style={{ minWidth: 0 }}>
            <h3 style={{ fontSize: 18 }}>{title}</h3>
            {subtitle && <div className="muted" style={{ marginTop: 2 }}>{subtitle}</div>}
          </div>
          <div className="row">{actions}<button className="icon-btn" onClick={onClose} aria-label="Close"><X size={18} /></button></div>
        </div>
        <div className="drawer-body">{children}</div>
      </aside>
    </div>
  );
}

export function Confirm({ title, children, confirmLabel = 'Confirm', danger, onConfirm, onCancel }) {
  const [busy, setBusy] = useState(false);
  return (
    <div className="overlay center" onMouseDown={(e) => e.target === e.currentTarget && onCancel()}>
      <div className="modal" role="alertdialog">
        <h3 style={{ fontSize: 17, marginBottom: 8 }}>{title}</h3>
        <div className="muted" style={{ marginBottom: 18 }}>{children}</div>
        <div className="row" style={{ justifyContent: 'flex-end' }}>
          <button className="btn" onClick={onCancel}>Cancel</button>
          <button className={`btn ${danger ? 'danger' : 'primary'}`} disabled={busy} onClick={async () => { setBusy(true); try { await onConfirm(); } finally { setBusy(false); } }}>
            {busy && <Spinner />}{confirmLabel}
          </button>
        </div>
      </div>
    </div>
  );
}

export function Pager({ page, pageSize, total, onPage, onSize }) {
  const pages = Math.max(1, Math.ceil(total / pageSize));
  const from = total ? (page - 1) * pageSize + 1 : 0;
  return (
    <div className="pager">
      <span className="muted">{total ? `${from.toLocaleString()}–${Math.min(page * pageSize, total).toLocaleString()} of ${total.toLocaleString()}` : 'No results'}</span>
      <div className="row">
        {onSize && (
          <select value={pageSize} onChange={(e) => onSize(Number(e.target.value))} aria-label="Rows per page">
            {[25, 50, 100, 200, 500, 1000].map((n) => <option key={n} value={n}>{n === 1000 ? 'All (up to 1000)' : `${n} / page`}</option>)}
          </select>
        )}
        <button className="btn sm" disabled={page <= 1} onClick={() => onPage(1)}>«</button>
        <button className="btn sm" disabled={page <= 1} onClick={() => onPage(page - 1)}>Prev</button>
        <span className="muted nowrap">Page {page} / {pages}</span>
        <button className="btn sm" disabled={page >= pages} onClick={() => onPage(page + 1)}>Next</button>
        <button className="btn sm" disabled={page >= pages} onClick={() => onPage(pages)}>»</button>
      </div>
    </div>
  );
}

export function SkeletonRows({ rows = 6, cols = 5 }) {
  return Array.from({ length: rows }).map((_, i) => (
    <tr key={i}>{Array.from({ length: cols }).map((__, j) => <td key={j}><div className="skeleton" style={{ width: `${50 + ((i * 13 + j * 29) % 45)}%` }} /></td>)}</tr>
  ));
}

export function PageHead({ title, children, actions }) {
  return (
    <div className="page-head">
      <div><h1>{title}</h1>{children && <p>{children}</p>}</div>
      <div className="row wrap">{actions}</div>
    </div>
  );
}

// lucide dropped brand icons, so a tiny local LinkedIn glyph
export function Linkedin({ size = 16 }) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
      <path d="M20.45 20.45h-3.56v-5.57c0-1.33-.03-3.04-1.85-3.04-1.86 0-2.14 1.45-2.14 2.94v5.67H9.35V9h3.41v1.56h.05c.48-.9 1.64-1.85 3.37-1.85 3.6 0 4.27 2.37 4.27 5.46v6.28zM5.34 7.43a2.06 2.06 0 1 1 0-4.12 2.06 2.06 0 0 1 0 4.12zM7.12 20.45H3.56V9h3.56v11.45zM22.22 0H1.77C.79 0 0 .77 0 1.73v20.54C0 23.23.79 24 1.77 24h20.45c.98 0 1.78-.77 1.78-1.73V1.73C24 .77 23.2 0 22.22 0z" />
    </svg>
  );
}
