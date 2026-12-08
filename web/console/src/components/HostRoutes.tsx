import { useState, type FormEvent } from 'react';
import { actionRequest } from '../lib/api';
import { useI18n } from '../lib/i18n';
import type { ActionEntry, AnyRecord } from '../lib/types';
import { Drawer } from './Overlay';

export default function HostRoutes({ actions, hostname, clientID, onClose, onChanged }: {
  actions: Map<string, ActionEntry>; hostname: string; clientID: string; onClose: () => void; onChanged: () => void;
}) {
  const { t } = useI18n();
  const [host, setHost] = useState(hostname);
  const [scheme, setScheme] = useState('https');
  const [path, setPath] = useState('/');
  const [result, setResult] = useState<AnyRecord>();
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  async function run(action: string, params: AnyRecord) {
    setBusy(true);
    setError('');
    try {
      if (action !== 'match') {
        await actionRequest(actions, 'hosts', action, {}, params);
        onChanged();
      }
      setResult(await actionRequest(actions, 'hosts', 'match', {}, { host, scheme, path, ...(clientID ? { client_id: clientID } : {}) }));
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
  return <Drawer title={t('路由命中测试')} onClose={onClose} footer={<button className="btn" onClick={onClose}>{t('关闭')}</button>}>
    <form onSubmit={search} className="form-grid">
      <label className="field">{t('协议')}<select value={scheme} onChange={event => setScheme(event.target.value)}><option>https</option><option>http</option></select></label>
      <label className="field">{t('域名')}<input name="host" value={host} onChange={event => setHost(event.target.value)} required /></label>
      <label className="field">{t('路径')}<input name="path" value={path} onChange={event => setPath(event.target.value)} /></label>
      <button className="btn primary" type="submit" disabled={busy}>{t('测试')}</button>
    </form>
    {error && <p role="alert">{error}</p>}
    {result && <div className="detail-sections">
      <dl className="details-list">
        <div><dt>{t('命中条目')}</dt><dd>{result.winner ? '#' + (result.winner.id || '—') + ' · ' + result.winner.pattern : '—'}</dd></div>
        <div><dt>{t('改写路径')}</dt><dd>{result.rewritten || '—'}</dd></div>
        <div><dt>{t('捕获组')}</dt><dd>{result.captures?.join(', ') || '—'}</dd></div>
      </dl>
      {result.chain?.length > 0 && <details><summary>{t('继承链')}</summary><pre className="console-output">{JSON.stringify(result.chain, null, 2)}</pre></details>}
      {tables?.map(([key, label]) => result[key]?.length > 0 && <section key={key}>
        <h3>{t(label)}</h3>
        <div className="table-wrap"><table><thead><tr><th>{t('域名')}</th><th>{t('路径')}</th><th>{t('目标')}</th><th>{t('状态')}</th><th>{t('操作')}</th></tr></thead>
          <tbody>{result[key].map((entry: AnyRecord, index: number) => <tr key={index}>
            <td>{entry.pattern}</td><td>{entry.location || entry.location_kind}</td><td>{entry.target}</td><td>{entry.outcome || entry.excluded_by}</td>
            <td><div className="row-actions">
              {key === 'table' && entry.id > 0 && entry.location_kind === 'regex' && actions.has('hosts:move') && ['up','down'].map(direction =>
                <button className="btn" disabled={busy} key={direction} onClick={() => void run('move', { id: entry.id, dir: direction })}>{t(direction === 'up' ? '上移' : '下移')}</button>)}
              {(key === 'excluded' || key === 'table' && entry.inherited) && entry.id > 0 && actions.has('hosts:exclude') &&
                <button className="btn" disabled={busy} onClick={() => void run('exclude', { id: entry.id, host, exclude: key !== 'excluded' })}>{t(key === 'excluded' ? '恢复继承' : '排除继承')}</button>}
            </div></td>
          </tr>)}</tbody></table></div>
      </section>)}
    </div>}
  </Drawer>;
}
