import { AlertTriangle, CheckCircle2, X, XCircle } from 'lucide-react';
import { useCallback, useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { useI18n } from '../lib/i18n';

function useAnimatedDismiss(onClose: () => void, busy = false) {
  const [closing, setClosing] = useState(false);
  const latest = useRef({ onClose, busy });
  latest.current = { onClose, busy };
  const timer = useRef<number | undefined>(undefined);
  const dismiss = useCallback(() => {
    if (timer.current !== undefined || latest.current.busy) return;
    setClosing(true);
    timer.current = window.setTimeout(() => latest.current.onClose(), 150);
  }, []);
  useEffect(() => () => window.clearTimeout(timer.current), []);
  return { closing, dismiss };
}

export function Drawer({ title, subtitle, children, footer, onClose, busy = false }: { title: string; subtitle?: string; children: ReactNode; footer: ReactNode; onClose: () => void; busy?: boolean }) {
  const { t } = useI18n();
  const closeRef = useRef<HTMLButtonElement>(null);
  const drawerRef = useRef<HTMLElement>(null);
  const { closing, dismiss } = useAnimatedDismiss(onClose, busy);
  useLayoutEffect(() => {
    const previous = document.activeElement as HTMLElement | null;
    const root = document.getElementById('root');
    const oldInert = root?.inert ?? false;
    const oldOverflow = document.body.style.overflow;
    root?.setAttribute('inert', '');
    document.body.style.overflow = 'hidden';
    closeRef.current?.focus({ preventScroll: true });
    const key = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.preventDefault();
        dismiss();
      }
      if (event.key !== 'Tab') return;
      const elements = Array.from(drawerRef.current?.querySelectorAll<HTMLElement>(
        'button, input, select, textarea, a[href], summary, [tabindex]'
      ) || []).filter(element => !element.matches(':disabled') && element.tabIndex >= 0 && element.getClientRects().length > 0);
      const first = elements[0], last = elements[elements.length - 1];
      if (!first) return;
      if (!drawerRef.current?.contains(document.activeElement) ||
          (event.shiftKey ? document.activeElement === first : document.activeElement === last)) {
        event.preventDefault();
        (event.shiftKey ? last : first).focus();
      }
    };
    window.addEventListener('keydown', key);
    return () => {
      window.removeEventListener('keydown', key);
      if (root) root.inert = oldInert;
      document.body.style.overflow = oldOverflow;
      previous?.focus({ preventScroll: true });
    };
  }, [dismiss]);
  return createPortal(<div className={`drawer-backdrop ${closing ? 'closing' : ''}`} onPointerDown={event => event.target === event.currentTarget && dismiss()}>
    <section ref={drawerRef} className="drawer" role="dialog" aria-modal="true" aria-label={title} onPointerDown={event => event.stopPropagation()}>
      <header className="drawer-head"><div><h2>{title}</h2>{subtitle && <p>{subtitle}</p>}</div><button ref={closeRef} className="icon-btn" onClick={dismiss} disabled={busy} aria-label={t('关闭')}><X /></button></header>
      <div className="drawer-body">{children}</div><footer className="drawer-foot">{footer}</footer>
    </section>
  </div>, document.body);
}

export function ConfirmDialog({ title, message, danger = true, busy, onCancel, onConfirm }: { title: string; message: string; danger?: boolean; busy?: boolean; onCancel: () => void; onConfirm: () => void }) {
  const { t } = useI18n();
  const { closing, dismiss } = useAnimatedDismiss(onCancel, busy);
  useEffect(() => { const key = (event: KeyboardEvent) => !busy && event.key === 'Escape' && dismiss(); window.addEventListener('keydown', key); return () => window.removeEventListener('keydown', key); }, [busy, dismiss]);
  return createPortal(<div className={`dialog-backdrop ${closing ? 'closing' : ''}`} onPointerDown={event => !busy && event.target === event.currentTarget && dismiss()}>
    <section className="dialog" role="alertdialog" aria-modal="true"><div className="dialog-icon"><AlertTriangle /></div><h3>{title}</h3><p>{message}</p>
      <div className="dialog-actions"><button className="btn" disabled={busy} onClick={dismiss}>{t('取消')}</button><button autoFocus className={`btn ${danger ? 'danger' : 'primary'}`} disabled={busy} onClick={onConfirm}>{t(busy ? '处理中…' : '确认')}</button></div>
    </section>
  </div>, document.body);
}

export interface ToastItem { id: number; message: string; type: 'success' | 'error' }
export function Toasts({ items, dismiss }: { items: ToastItem[]; dismiss: (id: number) => void }) {
  const { t } = useI18n();
  return createPortal(<div className="toast-region" aria-live="polite">{items.map(item => <div className={`toast ${item.type}`} key={item.id}>{item.type === 'success' ? <CheckCircle2 /> : <XCircle />}<span>{item.message}</span><button onClick={() => dismiss(item.id)} aria-label={t('关闭')}><X size={14} /></button></div>)}</div>, document.body);
}
