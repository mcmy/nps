import { Activity, ArrowDown, ArrowUp, Ban, Edit3, Eye, Filter, Globe2 as GlobeIcon, MoreHorizontal, Network as NetworkIcon, Play, Plus, QrCode, RefreshCw, RotateCcw, Search, Square, Trash2, Unplug, X } from 'lucide-react';
import { useCallback, useEffect, useMemo, useState } from 'react';
import { actionRequest, normalizeLegacyKeys, request, requestBlob } from '../lib/api';
import { tunnelModeOptions, type ResourceSpec } from '../lib/resources';
import { useI18n } from '../lib/i18n';
import type { ActionEntry, AnyRecord, Discovery, ResourceList } from '../lib/types';
import HostRoutes from './HostRoutes';
import LaunchEditor from './LaunchEditor';
import ResourceEditor, { type ResourceTool } from './ResourceEditor';
import { ConfirmDialog, Drawer } from './Overlay';

interface Props {
  discovery: Discovery;
  actions: Map<string, ActionEntry>;
  spec: ResourceSpec;
  notify: (message: string, type?: 'success' | 'error') => void;
}

export default function ResourcePage({ discovery, actions, spec, notify }: Props) {
  const { language, t } = useI18n();
  const [items, setItems] = useState<AnyRecord[]>([]);
  const [loading, setLoading] = useState(true);
  const initialQuery = useMemo(() => readHashQuery(), []);
  const [search, setSearch] = useState(initialQuery.get('search') || '');
  const [confirm, setConfirm] = useState<{ items: AnyRecord[]; action: string; title: string; message: string; danger?: boolean } | null>(null);
  const [selected, setSelected] = useState<Set<number>>(new Set());
  const [qrClient, setQRClient] = useState<AnyRecord | null>(null);
  const [tool, setTool] = useState<ResourceTool | null>(null);
  const [routeHost, setRouteHost] = useState('');
  const [details, setDetails] = useState<AnyRecord | null>(null);
  const [busy, setBusy] = useState(false);
  const [live, setLive] = useState(true);
  const [columnKeys, setColumnKeys] = useState<string[]>(() => {
    try {
      return JSON.parse(localStorage.getItem('nps-columns-' + spec.resource) || 'null') || spec.columns.map(column => column.key);
    } catch { return spec.columns.map(column => column.key); }
  });
  const columns = spec.columns.filter(column => columnKeys.includes(column.key));
  const [page, setPage] = useState(Number(initialQuery.get('page') || 1) || 1);
  const [pageSize, setPageSize] = useState(Number(initialQuery.get('limit') || 25) || 25);
  const [total, setTotal] = useState(0);
  const [sort, setSort] = useState(initialQuery.get('sort') || '');
  const [order, setOrder] = useState(initialQuery.get('order') || 'asc');
  const [hostOnline, setHostOnline] = useState('');
  const [hostEnabled, setHostEnabled] = useState('');
  const [clientFilter, setClientFilter] = useState(initialQuery.get('client_id') || '');
  const [modeFilter, setModeFilter] = useState(initialQuery.get('mode') || '');
  // The original list API's empty type means all modes for one client.
  const allModes = !discovery.session.is_admin || !!clientFilter.trim();
  const tunnelMode = modeFilter || (allModes ? '' : 'tcp');

  const has = useCallback((action: string) => actions.has(`${spec.resource}:${action}`), [actions, spec.resource]);
  const load = useCallback(async (silent = false) => {
    const entry = actions.get(`${spec.resource}:list`);
    if (!entry) return;
    if (!silent) setLoading(true);
    try {
      const localFilter = spec.resource === 'hosts' && !!(hostOnline || hostEnabled);
      const offset = (page - 1) * pageSize;
      const params = new URLSearchParams({ offset: String(localFilter ? 0 : offset), limit: String(localFilter ? 0 : pageSize), order });
      if (search.trim()) params.set('search', search.trim());
      if (sort) params.set('sort', sort);
      if (clientFilter && (spec.resource === 'tunnels' || spec.resource === 'hosts')) params.set('client_id', clientFilter);
      if (tunnelMode && spec.resource === 'tunnels') params.set('type', tunnelMode);
      const data = await request<ResourceList | AnyRecord[]>(`${entry.path}?${params}`, { method: entry.method });
      const list = Array.isArray(data) ? data : Array.isArray(data.items) ? data.items : Array.isArray((data as AnyRecord).rows) ? (data as AnyRecord).rows : [];
      const rows: AnyRecord[] = list.filter(Boolean).map((item: AnyRecord) => adaptLegacyItem(spec.resource, normalizeLegacyKeys(item) as AnyRecord));
      if (localFilter) {
        const matches = rows.filter(item => (!hostOnline || !!item.client?.is_connect === (hostOnline === 'online'))
          && (!hostEnabled || !item.is_close === (hostEnabled === 'enabled')));
        setItems(matches.slice(offset, offset + pageSize));
        setTotal(matches.length);
      } else {
        setItems(rows);
        setTotal(Array.isArray(data) ? list.length : Number(data.total ?? list.length));
      }
      if (!silent) setSelected(new Set());
    } catch (error) { if (!silent) notify((error as Error).message, 'error'); }
    finally { if (!silent) setLoading(false); }
  }, [actions, clientFilter, hostOnline, hostEnabled, tunnelMode, notify, order, page, pageSize, search, sort, spec.resource]);

  useEffect(() => { const timer = window.setTimeout(() => void load(), search ? 250 : 0); return () => window.clearTimeout(timer); }, [load, search]);
  useEffect(() => { updateHashQuery({ page, limit: pageSize, sort, order, client_id: clientFilter, mode: modeFilter, search }); }, [clientFilter, modeFilter, order, page, pageSize, search, sort]);
  useEffect(() => {
    if (!live || tool || details || confirm) return;
    const timer = window.setInterval(() => { if (!document.hidden) void load(true); }, 5000);
    return () => window.clearInterval(timer);
  }, [live, load, tool, details, confirm]);
  useEffect(() => { localStorage.setItem('nps-columns-' + spec.resource, JSON.stringify(columnKeys)); }, [columnKeys, spec.resource]);
  const filtered = items;
  const mutable = (item: AnyRecord) => !item.read_only && item.id !== 0 && (spec.resource !== 'tunnels' || item.mode !== 'service' && !item.generated);
  const pageCount = Math.max(1, Math.ceil(total / pageSize));

  function toggleSort(key: string) {
    setPage(1);
    const field = sortFieldForResource(spec.resource, key);
    if (sort === field) setOrder(value => value === 'asc' ? 'desc' : 'asc');
    else { setSort(field); setOrder('asc'); }
  }

  const createMode = ['tcp', 'udp', 'mixProxy', 'secret'].includes(tunnelMode) ? tunnelMode : 'tcp';

  async function openItem(item: AnyRecord) {
    setBusy(true);
    try {
      const data = has('read') ? await actionRequest(actions, spec.resource, 'read', { id: item.id }) : null;
      setDetails(data ? adaptLegacyItem(spec.resource, normalizeLegacyKeys(data) as AnyRecord) : item);
    } catch (error) { notify((error as Error).message, 'error'); }
    finally { setBusy(false); }
  }

  async function runAction() {
    if (!confirm) return;
    const { items: targets, action } = confirm;
    setBusy(true);
    try {
      for (const item of targets) {
        const apiAction = has('status') && (action === 'start' || action === 'stop') ? 'status' : action;
        const body: AnyRecord = {};
        if (apiAction === 'status') body.status = action === 'start' || (action === 'status' && !isEnabled(item, spec.resource));
        if (apiAction === 'clear') body.mode = 'flow';
        await actionRequest(actions, spec.resource, apiAction, { id: item.id }, body);
      }
      notify(t(action === 'delete' ? '已删除' : '操作完成'));
      setConfirm(null);
      await load();
    } catch (error) {
      notify((error as Error).message, 'error');
      setConfirm(null);
      await load();
    } finally { setBusy(false); }
  }

  function ask(item: AnyRecord, action: string) {
    const deleting = action === 'delete';
    const label = item.remark || item.username || item.host || `#${item.id}`;
    const labels: Record<string, string> = { upgrade: '升级客户端', delete: '删除', clear: '重置流量', start: '启动', stop: '停止', status: isEnabled(item, spec.resource) ? '停用' : '启用', kick: '强制下线' };
    const actionLabel = t(labels[action]);
    const resourceTitle = t(spec.title);
    const title = language === 'en' ? `${actionLabel} ${resourceTitle.toLowerCase()}` : `${actionLabel}${resourceTitle}`;
    const message = language === 'en'
      ? deleting ? `Deleting “${label}” cannot be undone. Confirm that this resource is no longer needed.` : `Perform ${actionLabel.toLowerCase()} on “${label}”?`
      : deleting ? `“${label}”删除后无法恢复，请确认该资源已不再使用。` : `确认对“${label}”执行${actionLabel}操作？`;
    setConfirm({ items: [item], action, title, message, danger: deleting || action === 'stop' || action === 'status' && isEnabled(item, spec.resource) });
  }

  function askBatch(action: string) {
    const targets = items.filter(item => selected.has(Number(item.id)));
    if (targets.length === 0) return;
    const labels: Record<string, string> = { delete: '删除', clear: '重置流量', start: '启动', stop: '停止' };
    const actionLabel = t(labels[action]);
    const count = targets.length;
    const title = language === 'en' ? `${actionLabel} ${count} ${t(spec.title).toLowerCase()}` : `批量${actionLabel}${spec.title}`;
    const message = language === 'en' ? `Perform ${actionLabel.toLowerCase()} on ${count} selected ${t(spec.title).toLowerCase()}?` : `确认对 ${count} 项${spec.title}执行${actionLabel}操作？`;
    setConfirm({ items: targets, action, title, message, danger: action === 'delete' || action === 'stop' });
  }

  const canBatch = has('delete') || has('status') || has('start') && has('stop');
  const selectedItems = items.filter(item => selected.has(Number(item.id)));
  const allFilteredSelected = filtered.length > 0 && filtered.filter(mutable).length > 0 && filtered.filter(mutable).every(item => selected.has(Number(item.id)));

  return <div className="page-enter resource-page">
    <header className="page-header"><div><h1>{t(spec.title)}</h1><p>{t(spec.description)}</p></div><div className="page-actions">
      <button className="btn" aria-pressed={live} onClick={() => setLive(value => !value)}>{t(live ? '暂停刷新' : '恢复刷新')}</button>
      <details className="column-picker"><summary className="btn">{t('显示列')}</summary><div className="panel">
        {spec.columns.map(column => <label key={column.key}><input type="checkbox" checked={columnKeys.includes(column.key)}
          disabled={columnKeys.length === 1 && columnKeys.includes(column.key)}
          onChange={event => setColumnKeys(keys => event.target.checked ? [...keys, column.key] : keys.filter(key => key !== column.key))} />
          {t(column.label)}</label>)}
      </div></details>
      <button className="icon-btn" onClick={() => void load()} aria-label={t('刷新')} title={t('刷新')}><RefreshCw /></button>
      {has('ping') && <button className="btn" disabled={!filtered.some(item => resourceID(item) > 0) || busy} onClick={async () => { setBusy(true); try { for (const item of filtered) { const id = resourceID(item); if (id > 0) await actionRequest(actions, spec.resource, 'ping', { id }, { id }); } notify(t('延迟测试完成')); } catch (error) { notify((error as Error).message, 'error'); } finally { setBusy(false); } }}><Activity />{t('测试可见客户端')}</button>}
      {spec.resource === 'hosts' && has('match') && <button className="btn" onClick={() => { setRouteHost(''); setTool({ kind: 'routes' }); }}>{t('路由命中测试')}</button>}
      {spec.resource === 'clients' && has('clear') && <button className="btn danger" onClick={() => ask({ id: 0, remark: t('全部客户端') }, 'clear')}>{t('全部重置流量')}</button>}
      {has('create') && <button className="btn primary" onClick={() => setTool({ kind: 'create', mode: createMode, clientID: clientFilter })}><Plus />{t('新增')}</button>}
    </div></header>
    <div className="toolbar"><div className="search"><Search /><input value={search} onChange={event => { setSearch(event.target.value); setPage(1); }} placeholder={language === 'en' ? `Search ${t(spec.title).toLowerCase()}` : `搜索${spec.title}`} aria-label={language === 'en' ? `Search ${t(spec.title).toLowerCase()}` : `搜索${spec.title}`} /></div>
      {(spec.resource === 'tunnels' || spec.resource === 'hosts') && <label className="toolbar-filter"><Filter size={14} /><input value={clientFilter} onChange={event => { setClientFilter(event.target.value); setPage(1); }} placeholder={t('客户端 ID')} aria-label={t('客户端 ID')} inputMode="numeric" /></label>}
      {spec.resource === 'tunnels' && <select className="toolbar-select" value={tunnelMode} onChange={event => { setModeFilter(event.target.value); setPage(1); }} aria-label={t('模式筛选')}>{allModes && <option value="">{t('全部模式')}</option>}{tunnelModeOptions.map(option => <option key={option.value} value={option.value}>{t(option.label)}</option>)}</select>}
      {spec.resource === 'hosts' && <>
        <select className="toolbar-select" aria-label={t('连接状态')} value={hostOnline} onChange={event => { setHostOnline(event.target.value); setPage(1); }}>
          <option value="">{t('连接状态')}</option><option value="online">{t('在线')}</option><option value="offline">{t('离线')}</option>
        </select>
        <select className="toolbar-select" aria-label={t('启用状态')} value={hostEnabled} onChange={event => { setHostEnabled(event.target.value); setPage(1); }}>
          <option value="">{t('启用状态')}</option><option value="enabled">{t('已启用')}</option><option value="disabled">{t('已停用')}</option>
        </select>
      </>}
      <span className="toolbar-count">{loading ? t('载入中') : `${total} ${t('项')}`}</span></div>
    {canBatch && selectedItems.length > 0 && <div className="bulk-bar"><strong>{selectedItems.length} {t('项已选择')}</strong><div className="bulk-actions">
      {(has('status') || has('start') && has('stop')) && <><button className="btn" onClick={() => askBatch('start')}><Play />{t('启动')}</button><button className="btn" onClick={() => askBatch('stop')}><Square />{t('停止')}</button></>}
      {has('clear') && <button className="btn" onClick={() => askBatch('clear')}><RotateCcw />{t('重置流量')}</button>}
      {has('delete') && <button className="btn danger" onClick={() => askBatch('delete')}><Trash2 />{t('删除')}</button>}
      <button className="icon-btn" onClick={() => setSelected(new Set())} title={t('取消选择')} aria-label={t('取消选择')}><X /></button>
    </div></div>}
    <div className="table-wrap"><table><thead><tr>{canBatch && <th className="select-cell"><input type="checkbox" aria-label={t('选择全部')} checked={allFilteredSelected} onChange={event => { const next = new Set(selected); for (const item of filtered.filter(mutable)) event.target.checked ? next.add(Number(item.id)) : next.delete(Number(item.id)); setSelected(next); }} /></th>}{columns.map(column => <th key={column.key}><button className="sort-button" type="button" onClick={() => toggleSort(column.key)}>{t(column.label)}{sort === sortFieldForResource(spec.resource, column.key) && (order === 'asc' ? <ArrowUp size={12} /> : <ArrowDown size={12} />)}</button></th>)}<th aria-label={t('操作')} /></tr></thead><tbody>
      {loading ? Array.from({ length: 6 }, (_, index) => <tr key={index}>{[...(canBatch ? [{ key: '_select' }] : []), ...columns, { key: '_action' }].map(column => <td key={column.key}><div className="skeleton">loading</div></td>)}</tr>) : filtered.map(item => <tr key={item.id}>{canBatch && <td className="select-cell"><input type="checkbox" aria-label={`${t('选择')} #${item.id}`} disabled={!mutable(item)} checked={selected.has(Number(item.id))} onChange={event => { const next = new Set(selected); event.target.checked ? next.add(Number(item.id)) : next.delete(Number(item.id)); setSelected(next); }} /></td>}{columns.map(column => <td key={column.key}>{renderCell(item, column.key, column.kind, t)}</td>)}<td><div className="row-actions">
        <button className="icon-btn" title={t('查看详情')} aria-label={t('查看详情')} onClick={() => void openItem(item)}><Eye /></button>
        {has('update') && mutable(item) && <button className="icon-btn" title={t('编辑')} aria-label={t('编辑')} onClick={() => setTool({ kind: 'edit', id: item.id })}><Edit3 /></button>}
        {spec.resource === 'clients' && actions.has('tunnels:list') && <button className="icon-btn" title={t('查看隧道')} aria-label={t('查看隧道')} onClick={() => navigateResource('tunnels', { client_id: item.id })}><NetworkIcon /></button>}
        {spec.resource === 'clients' && actions.has('hosts:list') && <button className="icon-btn" title={t('查看域名代理')} aria-label={t('查看域名代理')} onClick={() => navigateResource('hosts', { client_id: item.id })}><GlobeIcon /></button>}
        {spec.resource === 'clients' && (has('qrcode') || has('qrcode_generate')) && <button className="icon-btn" title={t('二维码')} aria-label={t('二维码')} onClick={() => setQRClient(item)}><QrCode /></button>}
        {spec.resource === 'clients' && has('kick') && item.is_connect && <button className="icon-btn" title={t('强制下线')} aria-label={t('强制下线')} onClick={() => ask(item, 'kick')}><Unplug /></button>}
        {spec.resource === 'clients' && has('upgrade') && item.can_update && <button className="btn" onClick={() => ask(item, 'upgrade')}>{t('升级客户端')}</button>}
        {(spec.resource === 'clients' && item.id > 0 || spec.resource === 'tunnels' && item.mode === 'secret') &&
          <button className="btn" onClick={() => setTool({ kind: 'launch', id: item.id })}>{t('连接命令')}</button>}
        {spec.resource === 'hosts' && has('match') && <button className="btn" onClick={() => { setRouteHost(item.host); setTool({ kind: 'routes' }); }}>{t('路由')}</button>}
        {has('ping') && resourceID(item) > 0 && <button className="icon-btn" title={t('测试延迟')} aria-label={t('测试延迟')} onClick={async () => { try { const id = resourceID(item); const data: any = await actionRequest(actions, spec.resource, 'ping', { id }, { id }); notify(`${t('延迟')} ${data.item?.rtt ?? data.rtt ?? '-'} ms`); } catch (error) { notify((error as Error).message, 'error'); } }}><Activity /></button>}
        {mutable(item) && has('clear') && <button className="icon-btn" title={t('重置流量')} aria-label={t('重置流量')} onClick={() => ask(item, 'clear')}><RotateCcw /></button>}
        {mutable(item) && has('start') && has('stop') && <button className="icon-btn" title={t(isEnabled(item, spec.resource) ? '停止' : '启动')} aria-label={t(isEnabled(item, spec.resource) ? '停止' : '启动')} onClick={() => ask(item, isEnabled(item, spec.resource) ? 'stop' : 'start')}>{isEnabled(item, spec.resource) ? <Square /> : <Play />}</button>}
        {mutable(item) && has('status') && <button className="icon-btn" title={t(isEnabled(item, spec.resource) ? '停用' : '启用')} aria-label={t(isEnabled(item, spec.resource) ? '停用' : '启用')} onClick={() => ask(item, 'status')}>{isEnabled(item, spec.resource) ? <Ban /> : <Play />}</button>}
        {mutable(item) && has('delete') && <button className="icon-btn" title={t('删除')} aria-label={t('删除')} onClick={() => ask(item, 'delete')}><Trash2 /></button>}
        {!has('update') && !has('delete') && <MoreHorizontal />}
      </div></td></tr>)}
    </tbody></table>{!loading && filtered.length === 0 && <div className="empty"><Search /><div>{t('没有匹配的数据')}</div></div>}</div>
    <div className="pagination"><span>{total ? `${(page - 1) * pageSize + 1}-${Math.min(page * pageSize, total)} / ${total}` : `0 / 0`}</span><label>{t('每页')}<select value={pageSize} onChange={event => { setPageSize(Number(event.target.value)); setPage(1); }}><option value="10">10</option><option value="25">25</option><option value="50">50</option><option value="100">100</option></select></label><button className="icon-btn" disabled={page <= 1 || loading} onClick={() => setPage(value => Math.max(1, value - 1))} title={t('上一页')} aria-label={t('上一页')}><ArrowUp className="rotate-90" /></button><strong>{page} / {pageCount}</strong><button className="icon-btn" disabled={page >= pageCount || loading} onClick={() => setPage(value => Math.min(pageCount, value + 1))} title={t('下一页')} aria-label={t('下一页')}><ArrowDown className="rotate-90" /></button></div>
    {details && <ResourceDetailsDrawer spec={spec} item={details} actions={actions} notify={notify} onChanged={() => void load()}
      onLaunch={() => { setTool({ kind: 'launch', id: details.id }); setDetails(null); }} onClose={() => setDetails(null)} />}
    {tool?.kind === 'routes' && <HostRoutes actions={actions} hostname={routeHost} clientID={clientFilter} onChanged={() => void load()} onClose={() => setTool(null)} />}
    {tool?.kind === 'launch' && <LaunchEditor resource={spec.resource} discovery={discovery} actions={actions} id={tool.id!} notify={notify} onClose={() => setTool(null)} />}
    {(tool?.kind === 'create' || tool?.kind === 'edit') && <ResourceEditor tool={tool} resource={spec.resource} discovery={discovery} actions={actions}
      notify={notify} onClose={() => setTool(null)} onSaved={(id, added, mode) => {
        setTool(added && (spec.resource === 'clients' || spec.resource === 'tunnels' && mode === 'secret') ? { kind: 'launch', id } : null);
        void load();
      }} />}
    {qrClient && <ClientQRCodeDrawer item={qrClient} actions={actions} onClose={() => setQRClient(null)} notify={notify} />}
    {confirm && <ConfirmDialog title={confirm.title} message={confirm.message} danger={confirm.danger} busy={busy} onCancel={() => setConfirm(null)} onConfirm={() => void runAction()} />}
  </div>;
}

function ResourceDetailsDrawer({ spec, item, actions, notify, onChanged, onLaunch, onClose }: {
  spec: ResourceSpec; item: AnyRecord; actions: Map<string, ActionEntry>; notify: Props['notify'];
  onChanged: () => void; onLaunch: () => void; onClose: () => void;
}) {
  const { t } = useI18n();
  const canLaunch = spec.resource === 'clients' && item.id > 0 || spec.resource === 'tunnels' && item.mode === 'secret';
  const fields = ['verify_key', 'local_addr', 'install_id', 'platform', 'version', 'last_online_time', 'service_kind',
    'target_type', 'location_kind', 'effective_rank', 'regex_rank', 'inherited_by', 'now_conn', 'upload_rate', 'download_rate'];
  const [switches, setSwitches] = useState(item);
  const [pending, setPending] = useState(false);
  const toggleModes = spec.resource === 'hosts' ? [
    ['auto_ssl', 'auto_ssl', '自动申请证书'], ['https_just_proxy', 'https_just_proxy', 'TLS 透传'],
    ['tls_offload', 'tls_offload', 'TLS 卸载'], ['auto_https', 'auto_https', '自动跳转 HTTPS'],
    ['auto_cors', 'auto_cors', '自动 CORS'], ['compat_mode', 'compat_mode', '兼容模式'], ['target_is_https', 'target_is_https', 'HTTPS 上游'],
  ] : item.mode === 'mixProxy' ? [['http', 'http_proxy', '启用 HTTP 代理'], ['socks5', 'socks5_proxy', '启用 SOCKS5']] : [];
  const clearModes: Array<[string, string]> = [['flow', '重置流量'], ['flow_limit', '清除流量上限'], ['time_limit', '清除到期限制']];
  if (spec.resource === 'clients') clearModes.push(['rate_limit', '清除速率上限'], ['conn_limit', '清除连接数限制'], ['tunnel_limit', '清除隧道数限制']);
  return <Drawer title={t('配置详情')} subtitle={spec.title + ' #' + item.id} onClose={onClose}
    footer={<>{canLaunch && <button className="btn" onClick={onLaunch}>{t('连接命令')}</button>}
      <button className="btn" onClick={onClose}>{t('关闭')}</button></>}>
    <dl className="details-list">{spec.columns.map(column => <DetailRow key={column.key} label={t(column.label)}
      value={renderCell(item, column.key, column.kind, t)} />)}
      {fields.filter(key => item[key] !== undefined && item[key] !== '').map(key => <DetailRow key={key} label={t(key)} value={item[key]} />)}
    </dl>
    {item.route_warnings?.length > 0 && <details className="editor-group"><summary>{t('路由警告')}</summary>
      <pre className="console-output">{JSON.stringify(item.route_warnings, null, 2)}</pre></details>}
    {item.connection_history && <details className="editor-group"><summary>{t('连接历史')}</summary>
      <pre className="console-output">{JSON.stringify(item.connection_history, null, 2)}</pre></details>}
    {item.link && <details className="editor-group"><summary>{t('连接详情')}</summary>
      <pre className="console-output">{JSON.stringify(item.link, null, 2)}</pre></details>}
    {item.shaped && <details className="editor-group"><summary>{t('流量整形')}</summary>
      <pre className="console-output">{JSON.stringify(item.shaped, null, 2)}</pre></details>}
    {actions.has(spec.resource + ':start') && actions.has(spec.resource + ':stop') && <div className="row-actions">
      {toggleModes.map(([mode, field, label]) => <button className="btn" key={mode} aria-pressed={!!switches[field]} disabled={pending}
        onClick={async () => {
          setPending(true);
          try {
            const result = await actionRequest(actions, spec.resource, switches[field] ? 'stop' : 'start', { id: item.id }, { mode });
            setSwitches(value => ({ ...value, [field]: !value[field] }));
            notify(result.msg);
            onChanged();
          } catch (error) { notify((error as Error).message, 'error'); }
          finally { setPending(false); }
        }}>{t(label)}</button>)}
    </div>}
    {actions.has(spec.resource + ':clear') && item.mode !== 'service' && <div className="row-actions">
      {clearModes.map(([mode, label]) => <button className="btn" key={mode} onClick={async () => {
        if (!window.confirm(t(label))) return;
        try {
          notify((await actionRequest(actions, spec.resource, 'clear', { id: item.id }, { mode })).msg);
          onChanged();
        } catch (error) { notify((error as Error).message, 'error'); }
      }}>{t(label)}</button>)}
    </div>}
  </Drawer>;
}

function ClientQRCodeDrawer({ item, actions, notify, onClose }: { item: AnyRecord; actions: Map<string, ActionEntry>; notify: (message: string, type?: 'success' | 'error') => void; onClose: () => void }) {
  const { t } = useI18n();
  const [totp, setTotp] = useState(false);
  const [text, setText] = useState(String(item.verify_key || ''));
  const [imageURL, setImageURL] = useState('');
  const [busy, setBusy] = useState(false);
  useEffect(() => () => { if (imageURL) URL.revokeObjectURL(imageURL); }, [imageURL]);
  async function generate() {
    const entry = actions.get('clients:qrcode') || actions.get('clients:qrcode_generate');
    if (!entry || !totp && !text.trim()) return;
    setBusy(true);
    try {
      const params = totp
        ? new URLSearchParams({ account: item.web_user_name || '', secret: item.web_totp_secret })
        : new URLSearchParams({ text: text.trim() });
      const url = entry.path + '?' + params;
      const blob = await requestBlob(url);
      if (imageURL) URL.revokeObjectURL(imageURL);
      setImageURL(URL.createObjectURL(blob));
    } catch (error) { notify((error as Error).message, 'error'); }
    finally { setBusy(false); }
  }
  return <Drawer title={t('客户端二维码')} subtitle={`#${item.id} · ${item.remark || item.verify_key || ''}`} onClose={onClose} footer={<><button className="btn" onClick={onClose}>{t('关闭')}</button><button className="btn primary" disabled={busy || !totp && !text.trim()} onClick={() => void generate()}><QrCode />{t(busy ? '生成中…' : '生成二维码')}</button></>}>
    <div className="qr-editor">{item.web_totp_secret && <label className="field"><span><input type="checkbox" checked={totp}
      onChange={event => setTotp(event.target.checked)} /> {t('生成 TOTP 二维码')}</span></label>}<div className="field full"><label htmlFor="qr-text">{t('二维码内容')}</label><textarea id="qr-text" rows={5} value={text} onChange={event => setText(event.target.value)} placeholder={t('输入客户端命令、配置地址或验证密钥')} /></div>{imageURL ? <img className="qr-image" src={imageURL} alt={t('客户端二维码')} /> : <div className="qr-placeholder"><QrCode /><span>{t('生成后可扫码导入')}</span></div>}</div>
  </Drawer>;
}

function DetailRow({ label, value }: { label: string; value: any }) {
  return <div><dt>{label}</dt><dd>{String(value)}</dd></div>;
}


function parseTimeValue(value: unknown) {
  if (value === undefined || value === null) return null;
  const raw = String(value).trim();
  if (!raw || raw.startsWith('0001-01-01')) return null;
  const numeric = Number(raw);
  const date = Number.isFinite(numeric) && numeric > 0 && /^\d+$/.test(raw) ? new Date(numeric * 1000) : new Date(raw);
  if (Number.isNaN(date.getTime()) || date.getFullYear() <= 1) return null;
  return date;
}

function formatDateTime(value: unknown, empty = '-', options?: Intl.DateTimeFormatOptions) {
  const date = parseTimeValue(value);
  return date ? date.toLocaleString([], options) : empty;
}

function isEnabled(item: AnyRecord, resource: string) {
  if (resource === 'hosts') return !item.is_close;
  return item.run_status ?? item.status ?? item.is_connect;
}

function renderCell(item: AnyRecord, key: string, kind = '', t: (value: string) => string) {
  const value = item[key];
  if (kind === 'title') return <div><div className="cell-title">{value || t('未命名')}</div>{item.id && key !== 'username' && <div className="cell-sub">#{item.id}</div>}</div>;
  if (kind === 'online' || kind === 'inverseOnline') {
    const enabled = kind === 'inverseOnline' ? !value : !!value;
    return <span className={`badge ${enabled ? 'ok' : 'off'}`}>{t(enabled ? '正常' : '停用')}</span>;
  }
  if (kind === 'bytes') return <span className="mono">{formatBytes(Number(value || 0), key.includes('rate'))}{key.includes('rate') && '/s'}</span>;
  if (kind === 'time') return formatDateTime(value, t('无限制'), { dateStyle: 'short', timeStyle: 'short' });
  if (kind === 'client') return String(item.client?.remark || value || '-');
  if (kind === 'mono' || kind === 'id' || kind === 'number') return <span className="mono">{String(value ?? '-')}</span>;
  if (kind === 'mode') return <span className="badge mode-badge">{modeLabel(value, t)}</span>;
  return String(value ?? '-');
}

function modeLabel(value: unknown, t: (value: string) => string) {
  const option = tunnelModeOptions.find(item => String(item.value) === String(value));
  return option ? t(option.label) : String(value || '-');
}

function resourceID(item: AnyRecord) {
  return Number(item.id ?? item.ID ?? 0);
}

function adaptLegacyItem(resource: string, item: AnyRecord) {
  const result = { ...item };
  if (result.client?.id !== undefined) result.client_id = result.client.id;
  if (result.target && typeof result.target === 'object') result.target = result.target.target_str || result.target.targetStr || '';
  if (result.flow && typeof result.flow === 'object') {
    const flow = result.flow;
    result.total_bytes = Number(flow.inlet_flow || 0) + Number(flow.export_flow || 0);
    result.service_total_bytes = result.total_bytes;
  }
  if (resource === 'clients') {
    result.total_bytes = Number(result.inlet_flow || result.flow?.inlet_flow || 0) + Number(result.export_flow || result.flow?.export_flow || 0);
    result.total_now_rate_total_bps = 8 * (Number(result.upload_rate || 0) + Number(result.download_rate || 0));
  }
  result.now_rate_total_bps = 8 * (Number(result.upload_rate || 0) + Number(result.download_rate || 0));
  result.service_now_rate_total_bps = result.now_rate_total_bps;
  result.expire_at = result.flow?.time_limit;
  if (resource === 'tunnels') {
    result.run_status = result.run_status ?? result.status;
    if (result.ports) result.port = result.ports;
  }
  return result;
}


export function formatBytes(value: number, bits = false) {
  const unit = bits ? 1000 : 1024;
  const labels = bits ? ['bit', 'Kbit', 'Mbit', 'Gbit', 'Tbit'] : ['B', 'KB', 'MB', 'GB', 'TB'];
  let index = 0;
  while (Math.abs(value) >= unit && index < labels.length - 1) { value /= unit; index++; }
  return `${value >= 10 || index === 0 ? value.toFixed(0) : value.toFixed(1)} ${labels[index]}`;
}

function readHashQuery() {
  const raw = window.location.hash.replace(/^#\/?/, '');
  const index = raw.indexOf('?');
  return new URLSearchParams(index >= 0 ? raw.slice(index + 1) : '');
}

function updateHashQuery(values: Record<string, string | number>) {
  const raw = window.location.hash.replace(/^#\/?/, '');
  const page = raw.split('?')[0] || 'dashboard';
  const query = new URLSearchParams();
  for (const [key, value] of Object.entries(values)) {
    if (String(value) === '') continue;
    if (key === 'page' && Number(value) === 1) continue;
    if (key === 'limit' && Number(value) === 25) continue;
    if (key === 'order' && value === 'asc') continue;
    query.set(key, String(value));
  }
  const next = `#/${page}${query.toString() ? `?${query}` : ''}`;
  if (window.location.hash !== next) window.history.replaceState(null, '', next);
}

function navigateResource(page: 'tunnels' | 'hosts', params: Record<string, string | number>) {
  const query = new URLSearchParams(Object.entries(params).map(([key, value]) => [key, String(value)]));
  window.location.hash = `/${page}?${query}`;
}

function sortFieldForResource(resource: string, key: string) {
  const common: Record<string, string> = { id: 'Id', remark: 'Remark', client_id: 'Client.Id', target: 'Target.TargetStr', port: 'Port', mode: 'Mode', status: 'Status', is_connect: 'IsConnect', now_conn: 'NowConn', expire_at: 'ExpireAt', total_bytes: 'TotalFlow', service_total_bytes: 'TotalFlow', now_rate_total_bps: 'Speed', service_now_rate_total_bps: 'Speed', run_status: 'Status' };
  if (resource === 'clients') return ({ ...common, addr: 'Addr', version: 'Version', total_now_rate_total_bps: 'Speed' } as Record<string, string>)[key] || 'Id';
  if (resource === 'hosts') return ({ ...common, host: 'Host', is_close: 'Status' } as Record<string, string>)[key] || 'Id';
  if (resource === 'tunnels') return ({ ...common, run_status: 'RunStatus' } as Record<string, string>)[key] || 'Id';
  return common[key] || 'Id';
}
