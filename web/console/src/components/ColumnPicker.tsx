import { ChevronDown, Columns3 } from 'lucide-react';
import { useEffect, useId, useLayoutEffect, useRef, useState } from 'react';
import { useI18n } from '../lib/i18n';
import type { ResourceSpec } from '../lib/resources';

export default function ColumnPicker({ columns, visible, onChange }: {
  columns: ResourceSpec['columns']; visible: string[]; onChange: (key: string, checked: boolean) => void;
}) {
  const { t } = useI18n();
  const [open, setOpen] = useState(false);
  const id = useId();
  const anchor = useRef<HTMLDivElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  const panel = useRef<HTMLDivElement>(null);

  useLayoutEffect(() => {
    const options = panel.current;
    if (!open || !options) return;
    function position() {
      if (!options || !trigger.current) return;
      const { top, right, bottom } = trigger.current.getBoundingClientRect();
      const gap = 6;
      const inset = 12;
      // On a scrolled page the sticky header limits the space above the trigger.
      const above = top - (document.querySelector('.topbar')?.getBoundingClientRect().bottom ?? 0) - gap;
      const below = window.innerHeight - bottom - gap - inset;
      const placeAbove = below < options.scrollHeight && above > below;
      options.style.maxHeight = Math.max(0, placeAbove ? above : below) + 'px';
      options.style.insetBlock = placeAbove ? 'auto calc(100% + 6px)' : 'calc(100% + 6px) auto';
      const left = Math.min(Math.max(inset, right - options.offsetWidth), window.innerWidth - inset - options.offsetWidth);
      options.style.translate = (left - right + options.offsetWidth) + 'px';
    }
    position();
    options.querySelector<HTMLInputElement>('input:not(:disabled)')?.focus({ preventScroll: true });
    window.addEventListener('resize', position);
    window.addEventListener('scroll', position);
    return () => {
      window.removeEventListener('resize', position);
      window.removeEventListener('scroll', position);
    };
  }, [open]);

  useEffect(() => {
    if (!open) return;
    function outside(event: PointerEvent) {
      if (!anchor.current?.contains(event.target as Node)) setOpen(false);
    }
    document.addEventListener('pointerdown', outside);
    return () => document.removeEventListener('pointerdown', outside);
  }, [open]);

  return <div className="column-picker" ref={anchor}
    onBlur={event => { if (!event.currentTarget.contains(event.relatedTarget)) setOpen(false); }}
    onKeyDown={event => {
      if (!open || event.key !== 'Escape') return;
      event.preventDefault();
      setOpen(false);
      trigger.current?.focus();
    }}>
    <button ref={trigger} id={id + '-button'} type="button" className="btn"
      aria-expanded={open} aria-controls={id} onClick={() => setOpen(value => !value)}>
      <Columns3 />{t('显示列')}<ChevronDown className="picker-chevron" />
    </button>
    <div ref={panel} id={id} className="picker-panel column-options panel" role="group" aria-labelledby={id + '-button'} hidden={!open}>
      {columns.map(column => {
        const checked = visible.includes(column.key);
        return <label className="picker-option" key={column.key}>
          <input type="checkbox" checked={checked} disabled={checked && visible.length === 1}
            onChange={event => onChange(column.key, event.target.checked)} />
          <span>{t(column.label)}</span>
        </label>;
      })}
    </div>
  </div>;
}
