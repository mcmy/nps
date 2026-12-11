import { Check, ChevronDown } from 'lucide-react';
import { useId, useLayoutEffect, useRef, useState, type KeyboardEvent } from 'react';
import { useI18n } from '../lib/i18n';

export type PickerOption = { value: string; label: string };

interface Props {
  label: string;
  value: string;
  options: PickerOption[];
  onChange: (value: string) => void;
  name?: string;
  field?: boolean;
  className?: string;
  disabled?: boolean;
  required?: boolean;
  error?: string;
  search?: { label: string; value: string; onChange: (value: string) => void; pending: boolean; empty: boolean };
  onOpenChange?: (open: boolean) => void;
}

export default function SinglePicker({
  label, value, options, onChange, name, field, className = '', disabled, required, error, search, onOpenChange,
}: Props) {
  const { t } = useI18n();
  const id = useId();
  const root = useRef<HTMLDivElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  const panel = useRef<HTMLDivElement>(null);
  const list = useRef<HTMLDivElement>(null);
  const searchInput = useRef<HTMLInputElement>(null);
  const [open, setOpen] = useState(false);
  const [invalid, setInvalid] = useState(false);
  const [cursor, setCursor] = useState<string>();
  const selected = options.find(option => option.value === value);
  const active = options.findIndex(option => option.value === cursor);
  const activeID = active >= 0 ? id + '-option-' + active : undefined;
  const visible = open && !disabled;

  function toggle(next: boolean, focus = false) {
    if (focus) trigger.current?.focus({ preventScroll: true });
    if (next) setCursor(selected?.value ?? options[0]?.value);
    setOpen(next);
    onOpenChange?.(next);
  }

  useLayoutEffect(() => {
    const popup = panel.current;
    const anchor = trigger.current;
    if (!visible || !popup || !anchor) return;
    if (typeof popup.showPopover === 'function') {
      popup.setAttribute('popover', 'manual');
      popup.showPopover();
    }
    const viewport = window.visualViewport;
    const drawerBody = anchor.closest('.drawer-body');
    const drawer = drawerBody?.closest('.drawer');
    const bounds = drawerBody ?? document.querySelector('.topbar');
    function position() {
      if (!popup || !anchor) return;
      const rect = anchor.getBoundingClientRect();
      const frame = bounds?.getBoundingClientRect();
      const inset = 8;
      const gap = 6;
      const top = (viewport?.offsetTop ?? 0) + inset;
      const left = (viewport?.offsetLeft ?? 0) + inset;
      const right = left + (viewport?.width ?? document.documentElement.clientWidth) - inset * 2;
      const bottom = top + (viewport?.height ?? window.innerHeight) - inset * 2;
      const minY = Math.max(top, (drawerBody ? frame?.top : frame?.bottom) ?? top);
      const maxY = Math.min(bottom, drawerBody ? frame?.bottom ?? bottom : bottom);
      const above = rect.top - minY - gap;
      const below = maxY - rect.bottom - gap;
      const width = Math.min(Math.max(220, rect.width), right - left);
      popup.style.width = width + 'px';
      const preferredHeight = searchInput.current ? 280 : Math.min(360, (list.current?.scrollHeight ?? 0) + 14);
      const placeAbove = below < preferredHeight && above > below;
      popup.style.left = Math.max(left, Math.min(rect.left, right - width)) + 'px';
      popup.style.maxHeight = Math.max(0, Math.min(preferredHeight, placeAbove ? above : below)) + 'px';
      popup.style.top = placeAbove ? 'auto' : rect.bottom + gap + 'px';
      popup.style.bottom = placeAbove ? window.innerHeight - rect.top + gap + 'px' : 'auto';
      popup.style.visibility = rect.height && rect.bottom > minY && rect.top < maxY ? '' : 'hidden';
    }
    position();
    (searchInput.current ?? list.current)?.focus({ preventScroll: true });
    window.addEventListener('resize', position);
    window.addEventListener('scroll', position, true);
    drawer?.addEventListener('animationend', position);
    viewport?.addEventListener('resize', position);
    viewport?.addEventListener('scroll', position);
    return () => {
      window.removeEventListener('resize', position);
      window.removeEventListener('scroll', position, true);
      drawer?.removeEventListener('animationend', position);
      viewport?.removeEventListener('resize', position);
      viewport?.removeEventListener('scroll', position);
    };
  }, [visible]);

  useLayoutEffect(() => {
    if (!activeID || !list.current) return;
    const option = document.getElementById(activeID);
    if (!option) return;
    const range = list.current.getBoundingClientRect();
    const row = option.getBoundingClientRect();
    if (row.top < range.top) list.current.scrollTop += row.top - range.top;
    if (row.bottom > range.bottom) list.current.scrollTop += row.bottom - range.bottom;
  }, [activeID, visible]);

  useLayoutEffect(() => {
    if (!visible) return;
    function outside(event: PointerEvent) {
      if (!root.current?.contains(event.target as Node)) toggle(false);
    }
    document.addEventListener('pointerdown', outside);
    return () => document.removeEventListener('pointerdown', outside);
  });

  function choose(option: PickerOption) {
    if (trigger.current?.matches(':disabled')) return;
    toggle(false, true);
    if (required && !option.value) setInvalid(true);
    else setInvalid(false);
    onChange(option.value);
  }

  function handleKey(event: KeyboardEvent<HTMLDivElement>) {
    if (!visible || event.nativeEvent.isComposing) return;
    if (event.key === 'Escape') {
      event.preventDefault();
      event.stopPropagation();
      toggle(false, true);
      return;
    }
    const typing = event.target === searchInput.current;
    let next = active;
    switch (event.key) {
      case 'ArrowDown': next = Math.min(active + 1, options.length - 1); break;
      case 'ArrowUp': next = active < 0 ? options.length - 1 : Math.max(0, active - 1); break;
      case 'Home': if (typing) return; next = 0; break;
      case 'End': if (typing) return; next = options.length - 1; break;
      case ' ': if (typing) return; /* falls through */
      case 'Enter':
        if (event.target === trigger.current) return;
        event.preventDefault();
        if (options[active]) choose(options[active]);
        return;
      default: return;
    }
    event.preventDefault();
    setCursor(options[next]?.value);
  }

  return <div ref={root} className={`single-picker ${field ? 'field' : ''} ${className}`}
    onBlur={event => { if (visible && !event.currentTarget.contains(event.relatedTarget)) toggle(false); }}
    onKeyDown={handleKey}>
    {field && <label htmlFor={id}>{label}</label>}
    {/* The required input participates in native form validation, including hidden tabs. */}
    {name && (required
      ? <input className="picker-validation" name={name} required value={value} autoComplete="off" onChange={() => {}}
          tabIndex={-1} aria-hidden="true" onInvalid={event => {
            event.preventDefault();
            setInvalid(true);
            trigger.current?.focus();
          }} />
      : <input type="hidden" name={name} value={value} disabled={disabled} />)}
    <button type="button" id={id} ref={trigger} className="btn picker-trigger" data-picker={name}
      aria-label={label} aria-describedby={id + '-value' + (error || invalid && !value ? ' ' + id + '-error' : '')}
      aria-haspopup="listbox" aria-expanded={visible} aria-controls={visible ? id + '-list' : undefined}
      aria-invalid={!!error || invalid && !value || undefined} disabled={disabled} onClick={() => toggle(!visible)}
      onKeyDown={event => {
        if (!visible && ['ArrowDown', 'ArrowUp'].includes(event.key)) {
          event.preventDefault();
          toggle(true);
        }
      }}>
      <span id={id + '-value'}>{selected?.label ?? (value || '—')}</span><ChevronDown className="picker-chevron" aria-hidden="true" />
    </button>
    {(error || invalid && !value) && <small id={id + '-error'} className="field-error" role="alert">{error || t('请选择客户端')}</small>}
    {visible && <div ref={panel} className="picker-panel single-options panel">
      {search && <div className="picker-search-area"><input ref={searchInput} className="picker-search" type="search" role="combobox"
        aria-label={search.label} placeholder={search.label} aria-expanded="true" aria-controls={id + '-list'}
        aria-activedescendant={activeID} aria-autocomplete="list" value={search.value} onChange={event => {
          setCursor(undefined);
          search.onChange(event.target.value);
        }} /></div>}
      <div ref={list} id={id + '-list'} className="picker-list" role="listbox" aria-label={label}
        tabIndex={-1} aria-activedescendant={search ? undefined : activeID} aria-busy={search?.pending || undefined}>
        {options.map((option, index) => <div key={option.value} id={id + '-option-' + index}
          role="option" data-value={option.value} aria-selected={option.value === value}
          className={`picker-option ${index === active ? 'active' : ''}`}
          onMouseDown={event => event.preventDefault()}
          onClick={() => choose(option)}>
          <Check aria-hidden="true" /><span>{option.label}</span>
        </div>)}
      </div>
      {search && (search.pending || search.empty) &&
        <div className="picker-status" role="status">{t(search.pending ? '载入中' : '没有匹配的客户端')}</div>}
    </div>}
  </div>;
}
