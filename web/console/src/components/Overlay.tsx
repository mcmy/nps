import { AlertTriangle, CheckCircle2, Info, X, XCircle } from 'lucide-react';
import { useCallback, useEffect, useId, useLayoutEffect, useRef, useState, type ReactNode, type RefObject } from 'react';
import { createPortal } from 'react-dom';
import { useI18n } from '../lib/i18n';

function useAnimatedDismiss(onClose: () => void, busy = false, canDismiss?: () => boolean) {
  const [closing, setClosing] = useState(false);
  const latest = useRef({ onClose, busy, canDismiss });
  latest.current = { onClose, busy, canDismiss };
  const timer = useRef<number | undefined>(undefined);
  const dismiss = useCallback(() => {
    if (timer.current !== undefined || latest.current.busy || latest.current.canDismiss?.() === false) return;
    setClosing(true);
    timer.current = window.setTimeout(() => latest.current.onClose(), 150);
  }, []);
  useEffect(() => () => window.clearTimeout(timer.current), []);
  return { closing, dismiss };
}

const focusable = 'button, input, select, textarea, a[href], summary, [tabindex]';

function useOverlayFocus(container: RefObject<HTMLElement>, initial: RefObject<HTMLElement>, dismiss: () => void) {
  useLayoutEffect(() => {
    const overlay = container.current;
    const layer = overlay?.parentElement;
    if (!overlay || !layer) return;
    const previous = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    const background = Array.from(document.querySelectorAll<HTMLElement>('#root, .drawer-backdrop, .dialog-backdrop'))
      .filter(element => element !== layer && !element.inert);
    background.forEach(element => { element.inert = true; });
    const oldOverflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    (initial.current?.matches(':disabled') ? overlay : initial.current ?? overlay).focus({ preventScroll: true });
    const key = (event: KeyboardEvent) => {
      if (layer.inert || event.defaultPrevented) return;
      if (event.key === 'Escape') {
        event.preventDefault();
        dismiss();
      }
      if (event.key !== 'Tab') return;
      const elements = Array.from(overlay.querySelectorAll<HTMLElement>(focusable))
        .filter(element => !element.matches(':disabled') && element.tabIndex >= 0 && element.getClientRects().length > 0);
      const first = elements[0], last = elements[elements.length - 1];
      if (!first || document.activeElement === overlay || !overlay.contains(document.activeElement) ||
          (event.shiftKey ? document.activeElement === first : document.activeElement === last)) {
        event.preventDefault();
        ((event.shiftKey ? last : first) ?? overlay).focus();
      }
    };
    window.addEventListener('keydown', key);
    return () => {
      window.removeEventListener('keydown', key);
      background.forEach(element => { element.inert = false; });
      document.body.style.overflow = oldOverflow;
      const target = previous?.matches(':disabled') ? previous.closest('form')?.querySelector<HTMLElement>(`:is(${focusable}):not(:disabled)`) : previous;
      target?.focus({ preventScroll: true });
    };
  }, [container, initial, dismiss]);
}

export function Drawer({ title, subtitle, children, footer, onClose, busy = false, canDismiss }: { title: string; subtitle?: string; children: ReactNode; footer: ReactNode; onClose: () => void; busy?: boolean; canDismiss?: () => boolean }) {
  const { t } = useI18n();
  const closeRef = useRef<HTMLButtonElement>(null);
  const drawerRef = useRef<HTMLElement>(null);
  const { closing, dismiss } = useAnimatedDismiss(onClose, busy, canDismiss);
  useOverlayFocus(drawerRef, closeRef, dismiss);
  return createPortal(<div className={`drawer-backdrop ${closing ? 'closing' : ''}`} onPointerDown={event => event.target === event.currentTarget && dismiss()}>
    <section ref={drawerRef} className="drawer" tabIndex={-1} role="dialog" aria-modal="true" aria-label={title} onPointerDown={event => event.stopPropagation()}>
      <header className="drawer-head"><div><h2>{title}</h2>{subtitle && <p>{subtitle}</p>}</div><button ref={closeRef} className="icon-btn" onClick={dismiss} disabled={busy} aria-label={t('关闭')}><X /></button></header>
      <div className="drawer-body">{children}</div><footer className="drawer-foot">{footer}</footer>
    </section>
  </div>, document.body);
}

export function ConfirmDialog({ title, message, danger = true, busy, onCancel, onConfirm }: { title: string; message: ReactNode; danger?: boolean; busy?: boolean; onCancel: () => void; onConfirm: () => void }) {
  const { t } = useI18n();
  const id = useId();
  const dialog = useRef<HTMLElement>(null);
  const cancel = useRef<HTMLButtonElement>(null);
  const { closing, dismiss } = useAnimatedDismiss(onCancel, busy);
  useOverlayFocus(dialog, cancel, dismiss);
  useLayoutEffect(() => { if (busy) dialog.current?.focus({ preventScroll: true }); }, [busy]);
  return createPortal(<div className={`dialog-backdrop ${closing ? 'closing' : ''}`} onPointerDown={event => !busy && event.target === event.currentTarget && dismiss()}>
    <section ref={dialog} className="dialog" tabIndex={-1} role="alertdialog" aria-modal="true" aria-busy={busy}
      aria-labelledby={id + '-title'} aria-describedby={id + '-message'}>
      <div className={`dialog-icon ${danger ? 'danger' : ''}`}>{danger ? <AlertTriangle /> : <Info />}</div>
      <h3 id={id + '-title'}>{title}</h3><div className="dialog-message" id={id + '-message'}>{message}</div>
      <div className="dialog-actions"><button ref={cancel} className="btn" disabled={busy || closing} onClick={dismiss}>{t('取消')}</button><button className={`btn ${danger ? 'danger' : 'primary'}`} disabled={busy || closing} onClick={onConfirm}>{t(busy ? '处理中…' : '确认')}</button></div>
    </section>
  </div>, document.body);
}

export interface ToastItem { id: number; message: string; type: 'success' | 'error' }
export function Toasts({ items, dismiss }: { items: ToastItem[]; dismiss: (id: number) => void }) {
  const { t } = useI18n();
  return createPortal(<div className="toast-region" aria-live="polite">{items.map(item => <div className={`toast ${item.type}`} key={item.id}>{item.type === 'success' ? <CheckCircle2 /> : <XCircle />}<span>{t(item.message)}</span><button onClick={() => dismiss(item.id)} aria-label={t('关闭')}><X size={14} /></button></div>)}</div>, document.body);
}
