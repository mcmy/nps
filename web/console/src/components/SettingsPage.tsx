import { ArrowDown, ArrowUp, Copy, RefreshCw, Search, Trash2 } from 'lucide-react';
import { useCallback, useEffect, useState } from 'react';
import { actionRequest } from '../lib/api';
import { copyText } from '../lib/clipboard';
import { useI18n } from '../lib/i18n';
import type { ActionEntry, AnyRecord } from '../lib/types';
import ColumnPicker from './ColumnPicker';
import { ConfirmDialog } from './Overlay';
import Pagination from './Pagination';
import RefreshControls from './RefreshControls';
import SinglePicker from './SinglePicker';

const columns = [
  { key: 'key', label: '标识' }, { key: 'ban_type', label: '类型' },
  { key: 'fail_times', label: '失败次数' }, { key: 'is_banned', label: '状态' },
  { key: 'last_login_time', label: '最后失败' },
];

type BanRecord = { key: string; ban_type: string; fail_times: number; is_banned: boolean; last_login_time: string };

export function BanList({ actions, notify }: { actions: Map<string, ActionEntry>; notify: (message: string, type?: 'success' | 'error') => void }) {
  const { language, t } = useI18n();
  const [items, setItems] = useState<BanRecord[]>([]);
  const [search, setSearch] = useState('');
  const [type, setType] = useState('');
  const [status, setStatus] = useState('');
  const [page, setPage] = useState(1);
  const [size, setSize] = useState(10);
  const [sort, setSort] = useState<{ key: keyof BanRecord; descending: boolean }>();
  const [visible, setVisible] = useState<string[]>(() => {
    try {
      const saved = JSON.parse(localStorage.getItem('nps-columns-bans') || 'null');
      if (Array.isArray(saved)) {
        const keys = columns.filter(column => saved.includes(column.key)).map(column => column.key);
        if (keys.length) return keys;
      }
    } catch {}
    return columns.map(column => column.key);
  });
  const [confirm, setConfirm] = useState<{ action: string; key?: string } | null>(null);
  const [busy, setBusy] = useState(false);
  const [loading, setLoading] = useState(true);
  const load = useCallback(async () => {
    setLoading(true);
    try {
      const data = await actionRequest(actions, 'security_bans', 'list');
      const rows = Array.isArray(data) ? data : data.items || data.rows || [];
      setItems(rows.map((item: AnyRecord) => ({
        key: item.key ?? item.Key, ban_type: item.ban_type ?? item.BanType,
        fail_times: item.fail_times ?? item.FailTimes, is_banned: item.is_banned ?? item.IsBanned,
        last_login_time: item.last_login_time ?? item.LastLoginTime,
      })));
    } catch (error) { notify((error as Error).message, 'error'); }
    finally { setLoading(false); }
  }, [actions, notify]);
  useEffect(() => { void load(); }, [load]);
  useEffect(() => { localStorage.setItem('nps-columns-bans', JSON.stringify(visible)); }, [visible]);
  const query = search.trim().toLowerCase();
  const filtered = items.filter(item => (!type || type === (item.ban_type === 'ip' ? 'ip' : 'user'))
    && (!status || item.is_banned === (status === 'banned')) && item.key.toLowerCase().includes(query));
  if (sort) filtered.sort((a, b) => {
    const left = a[sort.key];
    const right = b[sort.key];
    const difference = typeof left === 'string'
      ? left.localeCompare(String(right), undefined, { numeric: sort.key === 'key' })
      : Number(left) - Number(right);
    return sort.descending ? -difference : difference;
  });
  const pageRows = size ? filtered.slice((page - 1) * size, page * size) : filtered;
  const visibleColumns = columns.filter(column => visible.includes(column.key));
  async function mutate() {
    if (!confirm || busy) return;
    setBusy(true);
    try {
      await actionRequest(actions, 'security_bans', confirm.action, {}, confirm.key ? { key: confirm.key } : {});
      notify(t('封禁列表已更新'));
      setConfirm(null);
      await load();
    } catch (error) { notify((error as Error).message, 'error'); }
    finally { setBusy(false); }
  }
  function renderCell(item: BanRecord, key: string) {
    if (key === 'key') return <span className="detail-value mono">{item.key}
      <button className="icon-btn" aria-label={t('复制标识')} title={t('复制标识')} onClick={() => void copyText(item.key)
        .then(() => notify(t('已复制'))).catch(error => notify(error.message, 'error'))}><Copy /></button>
    </span>;
    if (key === 'ban_type') return <span className="badge">{item.ban_type === 'ip' ? 'IP' : t('用户')}</span>;
    if (key === 'is_banned') return <span className={`badge ${item.is_banned ? 'warn' : 'ok'}`}>{t(item.is_banned ? '已封禁' : '观察中')}</span>;
    return item[key as 'fail_times' | 'last_login_time'];
  }
  return <div className="page-enter">
    <header className="page-header"><div><h1>{t('封禁列表')}</h1><p>{t('查看登录失败记录并解除访问限制')}</p></div>
      <div className="page-actions">
        <RefreshControls onRefresh={() => void load()} loading={loading || busy} />
        <ColumnPicker columns={columns} visible={visible}
          onChange={(key, checked) => setVisible(keys => checked ? [...keys, key] : keys.filter(value => value !== key))} />
        {actions.has('security_bans:clean') && <button className="btn" disabled={busy} onClick={() => setConfirm({ action: 'clean' })}><RefreshCw />{t('清理过期')}</button>}
        {actions.has('security_bans:delete_all') && <button className="btn danger" disabled={busy} onClick={() => setConfirm({ action: 'delete_all' })}><Trash2 />{t('全部解除')}</button>}
      </div>
    </header>
    <div className="toolbar">
      <div className="search"><Search /><input value={search} onChange={event => { setSearch(event.target.value); setPage(1); }}
        aria-label={t('搜索 IP 或用户')} placeholder={t('搜索 IP 或用户')} /></div>
      <SinglePicker label={t('类型')} value={type} onChange={value => { setType(value); setPage(1); }}
        options={[{ value: '', label: t('全部类型') }, { value: 'ip', label: 'IP' }, { value: 'user', label: t('用户') }]} />
      <SinglePicker label={t('状态')} value={status} onChange={value => { setStatus(value); setPage(1); }}
        options={[{ value: '', label: t('全部状态') }, { value: 'banned', label: t('已封禁') }, { value: 'watching', label: t('观察中') }]} />
      <span className="toolbar-count">{loading ? '—' : `${filtered.length} ${t('项')}`}</span>
    </div>
    <div className="table-wrap"><table aria-busy={loading}><thead><tr>{visibleColumns.map(({ key, label }) =>
      <th key={key} aria-sort={sort?.key === key ? sort.descending ? 'descending' : 'ascending' : undefined}>
        <button className="sort-button" type="button" onClick={() => {
          setSort({ key: key as keyof BanRecord, descending: sort?.key === key && !sort.descending });
          setPage(1);
        }}>{t(label)}{sort?.key === key && (sort.descending ? <ArrowDown size={12} /> : <ArrowUp size={12} />)}</button>
      </th>)}<th aria-label={t('操作')} /></tr></thead>
      <tbody>{pageRows.map(item => <tr key={item.key}>
        {visibleColumns.map(column => <td key={column.key}>{renderCell(item, column.key)}</td>)}
        <td><div className="row-actions">{actions.has('security_bans:delete') &&
          <button className="icon-btn" disabled={busy} onClick={() => setConfirm({ action: 'delete', key: item.key })} title={t('解除')} aria-label={t('解除')}><Trash2 /></button>}
        </div></td>
      </tr>)}</tbody>
      </table>{!filtered.length && <div className="empty" role="status"><Search />
        <div>{t(loading ? '载入中' : items.length ? '没有匹配的数据' : '暂无封禁记录')}</div>
      </div>}
    </div>
    <Pagination page={page} size={size} total={filtered.length} loading={loading} setPage={setPage} setSize={setSize} />
    {confirm && <ConfirmDialog title={t(confirm.action === 'delete_all' ? '解除全部封禁' : confirm.action === 'clean' ? '清理过期记录' : '解除封禁')}
      message={confirm.key ? language === 'en' ? `Remove the access restriction for “${confirm.key}”?` : `确认解除“${confirm.key}”的访问限制？` : t('该操作会立即更新登录限制状态。')}
      danger={confirm.action !== 'clean'} busy={busy} onCancel={() => setConfirm(null)} onConfirm={() => void mutate()} />}
  </div>;
}
