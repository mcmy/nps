import { useLayoutEffect, useRef } from 'react';
import { useI18n } from './i18n';

type Draft = { message: string; busy: boolean };
const drafts = new Set<Draft>();

export function hasDraft() { return drafts.size > 0; }

export function canDiscardDraft() {
  if ([...drafts].some(draft => draft.busy)) return false;
  const draft = drafts.values().next().value;
  return !draft || window.confirm(draft.message);
}

function beforeUnload(event: BeforeUnloadEvent) {
  event.preventDefault();
  event.returnValue = '';
}

export function useDraft(dirty: boolean, busy = false) {
  const { t } = useI18n();
  const draft = useRef<Draft>({ message: '', busy: false });
  draft.current.message = t('有未保存的更改，放弃更改？');
  draft.current.busy = busy;
  useLayoutEffect(() => {
    if (!dirty) return;
    const entry = draft.current;
    drafts.add(entry);
    window.addEventListener('beforeunload', beforeUnload);
    return () => {
      drafts.delete(entry);
      if (!drafts.size) window.removeEventListener('beforeunload', beforeUnload);
    };
  }, [dirty]);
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
