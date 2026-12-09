import { useEffect, useState } from 'react';
import { actionRequest } from '../lib/api';
import { useI18n } from '../lib/i18n';
import type { ActionEntry, AnyRecord } from '../lib/types';
import { RouteWarnings } from './RouteFields';
import SinglePicker from './SinglePicker';

export default function HostInheritance({ actions, host, scheme: initialScheme, clientID, revision, busy, onLocate, onOverride, onExclude }: {
  actions: Map<string, ActionEntry>; host: string; scheme: string; clientID: string; revision: number; busy: boolean;
  onLocate: (id: number) => void; onOverride: (scheme: string, path: string) => void;
  onExclude: (id: number, host: string, excluded: boolean) => void;
}) {
  const { t } = useI18n();
  const [open, setOpen] = useState(false);
  const [scheme, setScheme] = useState(initialScheme === 'http' ? 'http' : 'https');
  const [result, setResult] = useState<AnyRecord>();
  const [error, setError] = useState('');
  useEffect(() => {
    if (!open) return;
    const controller = new AbortController();
    setError('');
    setResult(undefined);
    void actionRequest(actions, 'hosts', 'match', {}, { host, scheme, path: '', client_id: clientID }, controller.signal)
      .then(setResult).catch(cause => { if (!controller.signal.aborted) setError(cause.message); });
    return () => controller.abort();
  }, [actions, clientID, host, open, revision, scheme]);
  const groups = new Map<string, Array<{ entry: AnyRecord; excluded: boolean }>>();
  function add(entry: AnyRecord, excluded: boolean) {
    const group = groups.get(entry.pattern) || [];
    group.push({ entry, excluded });
    groups.set(entry.pattern, group);
  }
  result?.table?.filter((entry: AnyRecord) => entry.inherited).forEach((entry: AnyRecord) => add(entry, false));
  result?.excluded?.forEach((entry: AnyRecord) => add(entry, true));
  return <details className="site-inheritance" onToggle={event => setOpen(event.currentTarget.open)}>
    <summary>{t('继承与排除')}</summary>
    {open && <>
      <SinglePicker label={t('协议')} value={scheme} onChange={setScheme} options={['https', 'http'].map(value => ({ value, label: value }))} />
      {error ? <p role="alert">{t(error)}</p> : !result ? <p role="status">{t('载入中')}</p>
        : !groups.size && <p>{t('此站点没有继承或排除的规则')}</p>}
      {[...groups].map(([pattern, entries]) => <details key={pattern} className="route-disclosure">
        <summary>{pattern} · {entries.length}</summary>
        <ul>{entries.map(({ entry, excluded }, index) => <li key={index}>
          <span>{t(excluded ? '排除继承' : '继承来源')} · <code>{entry.location || t('其他客户端的规则')}</code>
            {entry.target && <> → <code>{entry.target}</code></>}</span>
          <RouteWarnings entries={entry.route_warnings} />
          {entry.id > 0 && <div className="row-actions">
            <button className="btn" onClick={() => onLocate(entry.id)}>{t('定位规则')}</button>
            {!excluded && actions.has('hosts:create') &&
              <button className="btn" onClick={() => onOverride(scheme, entry.location)}>{t('在本站点覆盖')}</button>}
            {actions.has('hosts:exclude') && <button className="btn" disabled={busy}
              onClick={() => onExclude(entry.id, excluded ? entry.excluded_by || host : host, !excluded)}>{t(excluded ? '恢复继承' : '排除继承')}</button>}
          </div>}
        </li>)}</ul>
      </details>)}
    </>}
  </details>;
}
