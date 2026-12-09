import { useLayoutEffect, useRef } from 'react';
import { useI18n } from './i18n';

type Draft = { message: string; busy: boolean; dirty: boolean };
const drafts = new Set<Draft>();

export function hasDraft() { return drafts.size > 0; }

export function canDiscardDraft() {
  if ([...drafts].some(draft => draft.busy)) return false;
  const draft = [...drafts].find(entry => entry.dirty);
  return !draft || window.confirm(draft.message);
}

function beforeUnload(event: BeforeUnloadEvent) {
  if (![...drafts].some(draft => draft.dirty)) return;
  event.preventDefault();
  event.returnValue = '';
}

export function useDraft(dirty: boolean, busy = false) {
  const { t } = useI18n();
  const draft = useRef<Draft>({ message: '', busy: false, dirty: false });
  Object.assign(draft.current, { message: t('有未保存的更改，放弃更改？'), busy, dirty });
  const active = dirty || busy;
  useLayoutEffect(() => {
    if (!active) return;
    const entry = draft.current;
    drafts.add(entry);
    window.addEventListener('beforeunload', beforeUnload);
    return () => {
      drafts.delete(entry);
      if (!drafts.size) window.removeEventListener('beforeunload', beforeUnload);
    };
  }, [active]);
  return canDiscardDraft;
}

export function useSaveShortcut(save: () => void, enabled: boolean) {
  const latest = useRef(save);
  latest.current = save;
  useLayoutEffect(() => {
    if (!enabled) return;
    function key(event: KeyboardEvent) {
      if (event.key !== 'Enter' || !(event.ctrlKey || event.metaKey) || event.repeat || event.defaultPrevented) return;
      event.preventDefault();
      latest.current();
    }
    window.addEventListener('keydown', key);
    return () => window.removeEventListener('keydown', key);
  }, [enabled]);
}
