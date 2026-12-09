import { useEffect, useRef, useState, type FormEvent } from 'react';
import { actionRequest } from '../lib/api';
import { useI18n } from '../lib/i18n';
import type { ActionEntry, AnyRecord } from '../lib/types';
import { Drawer } from './Overlay';
import { RouteWarnings } from './RouteFields';
import SinglePicker from './SinglePicker';

const outcomes: Record<string, string> = {
  won: '命中', no_match: '路径不匹配', invalid: '规则无效', lost_to_exact: '精确路径优先',
  lost_to_noregex_prefix: '优先前缀禁止匹配正则规则', lost_to_earlier_regex: '先匹配了另一条正则规则',
  lost_to_longer_prefix: '更长的前缀优先', lost_tie: '排序靠前的规则优先', lost_to_regex: '正则规则优先', lost_to_prefix: '前缀规则优先',
};

export default function HostRoutes({ actions, hostname, clientID, scheme: siteScheme, initialPath = '/', onClose, onChanged, onLocate, onOverride }: {
  actions: Map<string, ActionEntry>; hostname: string; clientID: string; scheme?: string; initialPath?: string;
  onClose: () => void; onChanged: () => void; onLocate: (id: number) => void;
  onOverride: (host: string, scheme: string, location: string) => void;
}) {
  const { t } = useI18n();
  const [host, setHost] = useState(hostname);
  const [scheme, setScheme] = useState(siteScheme === 'http' ? 'http' : 'https');
  const [path, setPath] = useState(initialPath);
  const [result, setResult] = useState<AnyRecord>();
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [tested, setTested] = useState('');
  const searched = useRef(false);
  const match = (name: string, side: string, sample: string) =>
    actionRequest(actions, 'hosts', 'match', {}, { host: name, scheme: side, path: sample, ...(clientID ? { client_id: clientID } : {}) });

  useEffect(() => {
    if (!hostname) return;
    let alive = true;
    void actionRequest(actions, 'hosts', 'match', {}, { host: hostname, scheme: siteScheme === 'http' ? 'http' : 'https', path: initialPath, client_id: clientID })
      .then(data => { if (alive && !searched.current) { setTested(hostname); setResult(data); } })
      .catch(cause => { if (alive && !searched.current) setError(cause.message); });
    return () => { alive = false; };
  }, [actions, clientID, hostname, initialPath, siteScheme]);

  async function run(action: string, params: AnyRecord) {
    if (busy) return;
    searched.current = true;
    setBusy(true);
    setError('');
    try {
      const name = action === 'match' ? host : tested;
      if (action !== 'match') {
        await actionRequest(actions, 'hosts', action, {}, params);
        onChanged();
      }
      setResult(await match(name, scheme, path));
      setTested(name);
    } catch (cause) { setError((cause as Error).message); }
    finally { setBusy(false); }
  }
  function search(event: FormEvent) {
    event.preventDefault();
    void run('match', {});
  }
  const tables = result && [
    ['table', '生效顺序'], ['candidates', '匹配候选'], ['overridden', '覆盖的条目'], ['excluded', '排除的条目'],
  ];
  return <Drawer title={t('路由命中测试')} busy={busy} onClose={onClose} footer={<button className="btn" disabled={busy} onClick={onClose}>{t('关闭')}</button>}>
    <form onSubmit={search} className="form-grid route-match-form">
      <SinglePicker field label={t('协议')} value={scheme} onChange={setScheme}
        options={['https', 'http'].map(value => ({ value, label: value }))} />
      <label className="field">{t('域名')}<input name="host" value={host} onChange={event => setHost(event.target.value)} required /></label>
      <label className="field">{t('路径')}<input name="path" value={path} onChange={event => setPath(event.target.value)} /></label>
      <button className="btn primary" type="submit" disabled={busy}>{t(busy ? '处理中…' : '测试')}</button>
    </form>
    {error && <p role="alert">{t(error)}</p>}
    {result && <div className="detail-sections route-match-results">
      <dl className="detail-grid">
        <div><dt>{t('命中条目')}</dt><dd>{result.winner ? '#' + (result.winner.id || '—') + ' · ' + result.winner.pattern : '—'}</dd></div>
        <div><dt>{t('主站点')}</dt><dd>{result.primary || t('此协议没有启用的匹配站点')}</dd></div>
        <div><dt>{t('改写路径')}</dt><dd>{result.rewritten || '—'}</dd></div>
        <div><dt>{t('捕获组')}</dt><dd>{result.captures?.join(', ') || '—'}</dd></div>
      </dl>
      {result.chain?.length > 0 && <details className="route-disclosure"><summary>{t('继承链')}</summary><ol>{result.chain.map((entry: AnyRecord) =>
        <li key={entry.pattern}><code>{entry.pattern}</code> · {t(entry.skipped ? '此协议没有启用的匹配站点' : entry.rank === 0 ? '主站点' : '继承来源')}</li>)}</ol></details>}
      {tables?.map(([key, label]) => result[key]?.length > 0 && <details className="route-disclosure" key={key} open={key === 'candidates' || key === 'table'}>
        <summary>{t(label)} · {result[key].length}</summary>
        <div className="table-wrap route-entry-table" role="region" aria-label={t(label)} tabIndex={0}><table><thead><tr><th>{t('域名')}</th><th>{t('路径')}</th><th>{t('目标')}</th><th>{t('状态')}</th><th>{t('操作')}</th></tr></thead>
          <tbody>{result[key].map((entry: AnyRecord, index: number) => <tr key={index}>
            <td>{entry.pattern}{entry.inherited && <> · {t('继承来源')}</>}</td><td><span className="mono">{entry.location || (entry.location_kind === 'other' ? t('其他客户端的规则') : entry.location_kind)}</span><RouteWarnings entries={entry.route_warnings} /></td>
            <td className="mono">{entry.target}</td><td>{entry.outcome ? t(outcomes[entry.outcome] || entry.outcome) : entry.excluded_by}</td>
            <td><div className="row-actions">
              {entry.id > 0 && <button className="btn" onClick={() => onLocate(entry.id)}>{t('定位规则')}</button>}
              {key === 'table' && entry.inherited && entry.id > 0 && actions.has('hosts:create') &&
                <button className="btn" onClick={() => onOverride(tested, scheme, entry.location)}>{t('在本站点覆盖')}</button>}
              {key === 'table' && entry.id > 0 && entry.location_kind === 'regex' && actions.has('hosts:move') && ['up','down'].map(direction =>
                <button className="btn" disabled={busy} key={direction} onClick={() => void run('move', { id: entry.id, dir: direction })}>{t(direction === 'up' ? '上移' : '下移')}</button>)}
              {(key === 'excluded' || key === 'table' && entry.inherited) && entry.id > 0 && actions.has('hosts:exclude') &&
                <button className="btn" disabled={busy} onClick={() => void run('exclude', { id: entry.id, host: key === 'excluded' ? entry.excluded_by || tested : tested, exclude: key !== 'excluded' })}>{t(key === 'excluded' ? '恢复继承' : '排除继承')}</button>}
            </div></td>
          </tr>)}</tbody></table></div>
      </details>)}
    </div>}
  </Drawer>;
}
