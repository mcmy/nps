import { Activity, ArrowDown, ArrowUp, Ban, ChevronDown, ChevronLeft, ChevronRight, Copy, Edit3, Eye, Filter, Globe2 as GlobeIcon, MoreHorizontal, Network as NetworkIcon, Play, Plus, QrCode, RotateCcw, Search, Square, Terminal, Trash2, Unplug, X } from 'lucide-react';
import { Fragment, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { actionRequest, normalizeLegacyKeys, pageData, request, requestBlob } from '../lib/api';
import { copyText } from '../lib/clipboard';
import { creatableTunnelModes, proxyMode, tunnelModeOptions, type ResourceSpec } from '../lib/resources';
import { useI18n } from '../lib/i18n';
import type { ActionEntry, AnyRecord, Discovery, ResourceList } from '../lib/types';
import ColumnPicker from './ColumnPicker';
import HostRoutes from './HostRoutes';
import LaunchEditor from './LaunchEditor';
import ResourceEditor, { type ResourceTool } from './ResourceEditor';
import { ConfirmDialog, Drawer } from './Overlay';
import RefreshControls from './RefreshControls';
import { RouteWarnings } from './RouteFields';

interface Props {
  discovery: Discovery;
  actions: Map<string, ActionEntry>;
  spec: ResourceSpec;
  notify: (message: string, type?: 'success' | 'error') => void;
}

const routeDragType = 'application/x-nps-route';

export default function ResourcePage({ discovery, actions, spec, notify }: Props) {
  const { language, t } = useI18n();
  const [items, setItems] = useState<AnyRecord[]>([]);
  const [loading, setLoading] = useState(true);
  const initialQuery = useMemo(() => readHashQuery(), []);
  const [search, setSearch] = useState(initialQuery.get('search') || '');
  const [confirm, setConfirm] = useState<{ items: AnyRecord[]; action: string; title: string; message: string; danger?: boolean; batch?: boolean } | null>(null);
  const [batchProgress, setBatchProgress] = useState('');
  const [pingResults, setPingResults] = useState<Record<number, string>>({});
  const [network, setNetwork] = useState<AnyRecord>({});
  const [hostClients, setHostClients] = useState<AnyRecord[]>([]);
  const [traffic, setTraffic] = useState<AnyRecord>();
  const [locateID, setLocateID] = useState(0);
  const [dragID, setDragID] = useState(0);
  const performing = useRef(false);
  const listRequest = useRef(0);
  const focusedBeforeRefresh = useRef<HTMLElement | null>(null);
  const searchInput = useRef<HTMLInputElement>(null);
  const pings = useRef(new Set<number>());
  const [selected, setSelected] = useState<Set<number>>(new Set());
  const [qrClient, setQRClient] = useState<AnyRecord | null>(null);
  const [tool, setTool] = useState<ResourceTool | null>(null);
  const [details, setDetails] = useState<AnyRecord | null>(null);
  const [routeHost, setRouteHost] = useState('');
  const [expandedClients, setExpandedClients] = useState<Set<number>>(new Set());
  const [busy, setBusy] = useState(false);
  const [live, setLive] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [columnKeys, setColumnKeys] = useState<string[]>(() => {
    const defaults = spec.columns.map(column => column.key);
    try {
      const stored = JSON.parse(localStorage.getItem('nps-columns-' + spec.resource) || 'null');
      const valid = Array.isArray(stored) ? defaults.filter(key => stored.includes(key)) : [];
      return valid.length ? valid : defaults;
    } catch { return defaults; }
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
  const tunnelMode = modeFilter;

  const clientManagement = spec.resource !== 'clients' || discovery.session.is_admin;
  const has = useCallback((action: string) => actions.has(`${spec.resource}:${action}`) &&
    (clientManagement || !['status', 'delete', 'clear', 'kick', 'upgrade'].includes(action)), [actions, clientManagement, spec.resource]);
  const load = useCallback(async (silent = false, preserveRows = false) => {
    const entry = actions.get(`${spec.resource}:list`);
    if (!entry) return;
    const generation = ++listRequest.current;
    if (!silent && !preserveRows) setLoading(true);
    try {
      const localFilter = spec.resource === 'hosts';
      const offset = (page - 1) * pageSize;
      const params = new URLSearchParams({ offset: String(localFilter ? 0 : offset), limit: String(localFilter ? 0 : pageSize), order });
      if (search.trim() && !localFilter) params.set('search', search.trim());
      if (sort || localFilter) params.set('sort', sort || 'route');
      if (clientFilter && (spec.resource === 'tunnels' || spec.resource === 'hosts')) params.set('client_id', clientFilter);
      if (spec.resource === 'tunnels') params.set('type', tunnelMode || 'all');
      const data = await request<ResourceList | AnyRecord[]>(`${entry.path}?${params}`, { method: entry.method });
      if (generation !== listRequest.current) return;
      if (preserveRows && document.activeElement instanceof HTMLElement && document.activeElement.closest('.resource-page')) {
        focusedBeforeRefresh.current = document.activeElement;
      }
      if (spec.resource === 'clients') setTraffic(Array.isArray(data) ? undefined : (data as AnyRecord).traffic);
      const list = Array.isArray(data) ? data : Array.isArray(data.items) ? data.items : Array.isArray((data as AnyRecord).rows) ? (data as AnyRecord).rows : [];
      const rows: AnyRecord[] = list.filter(Boolean).map((item: AnyRecord) => adaptLegacyItem(spec.resource, normalizeLegacyKeys(item) as AnyRecord));
      if (localFilter) {
        const query = search.trim().toLowerCase();
        if (!clientFilter) setHostClients([...new Map(rows.filter(row => row.client).map(row => [row.client.id, row.client])).values()]);
        const matches = rows.filter(item => (!hostOnline || !!item.client?.is_connect === (hostOnline === 'online'))
          && (!hostEnabled || !item.is_close === (hostEnabled === 'enabled'))
          && (!query || [item.id, item.host, item.location, item.target, item.remark, item.path_template, item.client?.id, item.client?.remark]
            .some(value => value != null && String(value).toLowerCase().includes(query))));
        const sites = new Map<string, AnyRecord[]>();
        for (const row of matches) {
          const name = siteKey(row);
          if (!sites.has(name)) sites.set(name, []);
          sites.get(name)!.push(row);
        }
        const visibleSites = [...sites.values()].slice(offset, offset + pageSize);
        setItems(visibleSites.flatMap(rows => sort ? rows : rows.sort((a, b) => (a.effective_rank || 0) - (b.effective_rank || 0))));
        setTotal(sites.size);
      } else {
        setItems(rows);
        setTotal(Array.isArray(data) ? list.length : Number(data.total ?? list.length));
      }
      if (!silent) setSelected(new Set());
    } catch (error) { if (!silent && generation === listRequest.current) notify((error as Error).message, 'error'); }
    finally { if (generation === listRequest.current) setLoading(false); }
  }, [actions, clientFilter, hostOnline, hostEnabled, tunnelMode, notify, order, page, pageSize, search, sort, spec.resource]);

  useLayoutEffect(() => {
    const previous = focusedBeforeRefresh.current;
    focusedBeforeRefresh.current = null;
    if (previous && !previous.isConnected && document.activeElement === document.body) {
      searchInput.current?.focus({ preventScroll: true });
    }
  }, [items]);
  useEffect(() => { const timer = window.setTimeout(() => void load(), search ? 250 : 0); return () => window.clearTimeout(timer); }, [load, search]);
  useEffect(() => {
    updateHashQuery(spec.resource, { page, limit: pageSize, sort, order, client_id: clientFilter, mode: modeFilter, search });
  }, [clientFilter, modeFilter, order, page, pageSize, search, sort, spec.resource]);
  useEffect(() => {
    function syncQuery() {
      if (window.location.hash.split('?')[0] !== '#/' + spec.resource) return;
      const query = readHashQuery();
      setClientFilter(query.get('client_id') || '');
      setModeFilter(query.get('mode') || '');
      setSearch(query.get('search') || '');
      setPage(Number(query.get('page')) || 1);
      setPageSize(Number(query.get('limit')) || 25);
      setSort(query.get('sort') || '');
      setOrder(query.get('order') || 'asc');
    }
    window.addEventListener('hashchange', syncQuery);
    return () => window.removeEventListener('hashchange', syncQuery);
  }, [spec.resource]);
  useEffect(() => {
    if (!live || refreshing || tool || details || qrClient || confirm) return;
    const timer = window.setInterval(() => { if (!document.hidden) void load(true); }, 5000);
    return () => window.clearInterval(timer);
  }, [live, load, refreshing, tool, details, qrClient, confirm]);
  useEffect(() => { localStorage.setItem('nps-columns-' + spec.resource, JSON.stringify(columnKeys)); }, [columnKeys, spec.resource]);
  useEffect(() => {
    if (!locateID || loading || tool || details) return;
    const row = document.getElementById(`resource-${locateID}`);
    if (!row) return;
    row.scrollIntoView({ block: 'center' });
    row.focus({ preventScroll: true });
    setLocateID(0);
  }, [items, loading, locateID, tool, details]);
  useEffect(() => {
    if (spec.resource === 'clients') return;
    let active = true;
    void pageData(discovery, spec.resource === 'hosts' ? 'index/hostlist' : 'index/add')
      .then(data => { if (active) setNetwork(data); }).catch(() => {});
    return () => { active = false; };
  }, [discovery, spec.resource]);
  const groups = new Map<string, AnyRecord[]>();
  for (const item of items) {
    const key = spec.resource === 'hosts' ? siteKey(item) : '';
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key)!.push(item);
  }
  const mutable = (item: AnyRecord) => !item.read_only && !item.no_store && resourceID(item) > 0 &&
    (spec.resource !== 'tunnels' || item.mode !== 'service' && !item.generated);
  const localClient = (item: AnyRecord) => spec.resource === 'clients' && discovery.session.is_admin && resourceID(item) < 0 && !item.read_only;
  const canChangeStatus = (item: AnyRecord) => has('status') &&
    (mutable(item) || localClient(item) && resourceID(item) === -1 && !item.no_store);
  const pageCount = Math.max(1, Math.ceil(total / pageSize));
  const orderRoutes = spec.resource === 'hosts' && has('move') && !search && !hostOnline && !hostEnabled && !clientFilter;

  async function alterRoute(action: 'move' | 'exclude', id: number, params: AnyRecord, steps = 1) {
    if (performing.current) return;
    performing.current = true;
    setBusy(true);
    try {
      for (let step = 0; step < steps; step++) await actionRequest(actions, 'hosts', action, { id }, params);
      setLocateID(id);
    } catch (error) { notify((error as Error).message, 'error'); }
    finally {
      await load();
      performing.current = false;
      setBusy(false);
    }
  }

  function toggleSort(key: string) {
    setPage(1);
    const field = sortFieldForResource(spec.resource, key);
    if (sort === field) setOrder(value => value === 'asc' ? 'desc' : 'asc');
    else { setSort(field); setOrder('asc'); }
  }

  const createMode = creatableTunnelModes.some(mode => mode.value === tunnelMode) &&
    (tunnelMode !== 'tcpTrans' || discovery.features.transparent_tcp) ? tunnelMode : 'tcp';

  function openEditor(editor: ResourceTool) {
    setDetails(null);
    setTool(editor);
  }

  function openItem(item: AnyRecord) {
    setDetails(item);
  }

  async function runAction() {
    if (!confirm || performing.current) return;
    const { items: targets, action, batch } = confirm;
    performing.current = true;
    setBusy(true);
    const failures: string[] = [];
    let succeeded = 0;
    let skipped = 0;
    try {
      for (const [index, item] of targets.entries()) {
        const settled = isEnabled(item, spec.resource);
        if (batch && (!mutable(item) || action === 'start' && settled === true || action === 'stop' && settled === false && item.status !== true)) {
          skipped++;
          continue;
        }
        if (batch) setBatchProgress(`${index + 1} / ${targets.length}`);
        const apiAction = has('status') && (action === 'start' || action === 'stop') ? 'status' : action;
        const body: AnyRecord = {};
        if (apiAction === 'status') body.status = action === 'start' || (action === 'status' && !isEnabled(item, spec.resource));
        if (apiAction === 'clear') body.mode = 'flow';
        const controller = new AbortController();
        const timer = window.setTimeout(() => controller.abort(), 20_000);
        try {
          await actionRequest(actions, spec.resource, apiAction, { id: item.id }, body, controller.signal);
          succeeded++;
        } catch (error) {
          failures.push(`#${item.id}: ${controller.signal.aborted ? t('请求超时') : (error as Error).message}`);
        } finally { window.clearTimeout(timer); }
      }
      const summary = t('成功 {success} · 失败 {failed} · 跳过 {skipped}')
        .replace('{success}', String(succeeded)).replace('{failed}', String(failures.length)).replace('{skipped}', String(skipped));
      notify(batch ? [summary, ...failures].join('\n') : failures[0] || t(action === 'delete' ? '已删除' : '操作完成'),
        failures.length ? 'error' : 'success');
      setConfirm(null);
      await load();
    } finally {
      performing.current = false;
      setBatchProgress('');
      setBusy(false);
    }
  }

  async function ping(item: AnyRecord) {
    const id = resourceID(item);
    if (!item.is_connect || id <= 0 || pings.current.has(id)) return;
    pings.current.add(id);
    setPingResults(results => ({ ...results, [id]: '…' }));
    try {
      const data = await actionRequest(actions, spec.resource, 'ping', { id });
      const rtt = data.item?.rtt ?? data.rtt;
      setPingResults(results => ({ ...results, [id]: rtt == null ? t('失败') : rtt + ' ms' }));
    } catch {
      setPingResults(results => ({ ...results, [id]: t('失败') }));
    } finally { pings.current.delete(id); }
  }

  function copy(label: string, value: unknown) {
    return value ? <button className="icon-btn" title={t(label)} aria-label={t(label)} onClick={() => {
      void copyText(String(value)).then(() => notify(t('已复制'))).catch(error => notify(t(error.message), 'error'));
    }}><Copy /></button> : null;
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
    setConfirm({ items: targets, action, title, message, danger: action === 'delete' || action === 'stop', batch: true });
  }

  const canBatch = has('delete') || has('status') || has('start') && has('stop');
  const selectedItems = items.filter(item => selected.has(Number(item.id)));
  const selectable = items.filter(mutable);
  const allFilteredSelected = selectable.length > 0 && selectable.every(item => selected.has(Number(item.id)));
  const pingable = items.filter(item => item.is_connect && resourceID(item) > 0);

  return <div className={`page-enter resource-page resource-${spec.resource}`}>
    <header className="page-header"><div><h1>{t(spec.title)}</h1><p>{t(spec.description)}</p></div><div className="page-actions">
      <RefreshControls auto={{ running: live, toggle: () => setLive(value => !value) }} loading={refreshing}
        onRefresh={async () => {
          setRefreshing(true);
          try { await load(false, true); }
          finally { setRefreshing(false); }
        }} />
      <ColumnPicker columns={spec.columns} visible={columnKeys}
        onChange={(key, checked) => setColumnKeys(keys => checked ? [...keys, key] : keys.filter(value => value !== key))} />
      {spec.resource === 'clients' && has('clear') && <button className="btn" onClick={() => ask({ id: 0, remark: t('全部客户端') }, 'clear')}><RotateCcw />{t('全部重置流量')}</button>}
      {clientManagement && has('ping') && <button className="btn" disabled={!pingable.length || pingable.some(item => pingResults[resourceID(item)] === '…')}
        onClick={() => void Promise.all(pingable.map(ping))}><Activity />{t('测试可见客户端')}</button>}
      {spec.resource === 'hosts' && has('match') && <button className="btn" onClick={() => { setRouteHost(''); setTool({ kind: 'routes' }); }}>{t('路由命中测试')}</button>}
      {has('create') && <button className="btn primary" onClick={() => openEditor({ kind: 'create', mode: spec.resource === 'tunnels' ? createMode : undefined, clientID: clientFilter })}><Plus />{t('新增')}</button>}
    </div></header>
    {traffic && discovery.session.is_admin && <details className="panel traffic-panel"><summary><ChevronDown />{t('服务端转发流量')}<span>{formatBytes(traffic.in + traffic.out)}</span></summary>
      <dl className="detail-grid">
        <DetailRow label={t('接收')} value={`${formatBytes(traffic.in)} · ${formatBytes(traffic.inBps)}/s`} />
        <DetailRow label={t('发送')} value={`${formatBytes(traffic.out)} · ${formatBytes(traffic.outBps)}/s`} />
        <DetailRow label={t('累计流量')} value={formatBytes(traffic.in + traffic.out)} />
        <DetailRow label={t('服务端实际流量')} value={formatBytes((traffic.in + traffic.out) * 2)} />
        <DetailRow label={t('全局速率上限')} value={traffic.limit ? formatBytes(traffic.limit) + '/s' : t('无限制')} />
      </dl>
    </details>}
    <div className="toolbar"><div className="search"><Search /><input ref={searchInput} value={search} onChange={event => { setSearch(event.target.value); setPage(1); }} placeholder={language === 'en' ? `Search ${t(spec.title).toLowerCase()}` : `搜索${spec.title}`} aria-label={language === 'en' ? `Search ${t(spec.title).toLowerCase()}` : `搜索${spec.title}`} /></div>
      {(spec.resource === 'tunnels' || spec.resource === 'hosts') && <label className="toolbar-filter"><Filter size={14} /><input value={clientFilter} onChange={event => { setClientFilter(event.target.value); setPage(1); }} placeholder={t('客户端 ID')} aria-label={t('客户端 ID')} inputMode="numeric"
        list={spec.resource === 'hosts' ? 'host-clients' : undefined} /></label>}
      {spec.resource === 'hosts' && <datalist id="host-clients">{hostClients.map(client => <option key={client.id} value={client.id}>{client.remark}</option>)}</datalist>}
      {spec.resource === 'tunnels' && <select className="toolbar-select" value={tunnelMode} onChange={event => { setModeFilter(event.target.value); setPage(1); }} aria-label={t('模式筛选')}><option value="">{t('全部模式')}</option>{tunnelModeOptions.map(option => <option key={option.value} value={option.value}>{t(option.label)}</option>)}</select>}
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
    <div className="table-wrap"><table><thead><tr>{canBatch && <th className="select-cell"><input type="checkbox" aria-label={t('选择全部')} checked={allFilteredSelected} onChange={event => { const next = new Set(selected); for (const item of selectable) event.target.checked ? next.add(Number(item.id)) : next.delete(Number(item.id)); setSelected(next); }} /></th>}{columns.map(column => <th key={column.key}><button className="sort-button" type="button" onClick={() => toggleSort(column.key)}>{t(column.label)}{sort === sortFieldForResource(spec.resource, column.key) && (order === 'asc' ? <ArrowUp size={12} /> : <ArrowDown size={12} />)}</button></th>)}<th aria-label={t('操作')} /></tr></thead><tbody>
      {loading ? Array.from({ length: 6 }, (_, index) => <tr key={index}>{[...(canBatch ? [{ key: '_select' }] : []), ...columns, { key: '_action' }].map(column => <td key={column.key}><div className="skeleton">loading</div></td>)}</tr>) : [...groups].map(([site, rows]) => {
        const peers = orderRoutes ? rows.filter(row => row.location_kind === 'regex').sort((a, b) => a.regex_rank - b.regex_rank) : [];
        const schemes = new Set(rows.map(row => row.scheme));
        const siteLink = siteURL(site, schemes.size === 1 ? rows[0].scheme : 'all', network);
        return <Fragment key={site}>
        {site && <tr className="site-heading"><th colSpan={columns.length + (canBatch ? 2 : 1)}><div className="row-actions">
          <strong>{rows[0].host}</strong>
          {siteLink && <a className="btn" href={siteLink} target="_blank" rel="noreferrer">{t('打开站点')}</a>}
          {has('create') && <button className="btn" onClick={() => openEditor({ kind: 'create', host: rows[0].host, clientID: clientFilter, scheme: rows[0].scheme })}>{t('添加该站点路由')}</button>}
          {has('match') && <button className="btn" onClick={() => { setRouteHost(rows[0].host); setTool({ kind: 'routes', scheme: rows[0].scheme }); }}>{t('路由与继承')}</button>}
        </div></th></tr>}
        {rows.map(item => {
          const peer = peers.indexOf(item);
          const dragged = dragID ? peers.findIndex(row => row.id === dragID) : -1;
          const routeLink = site && siteURL(site, item.scheme, network, item.location);
          const expanded = expandedClients.has(item.id);
          return <Fragment key={item.id}><tr id={`resource-${item.id}`} tabIndex={-1} className={dragged >= 0 && peer >= 0 ? 'route-drop-target' : undefined}
            onDragOver={peer >= 0 ? event => {
              if (event.dataTransfer.types.includes(routeDragType)) event.preventDefault();
            } : undefined}
            onDrop={peer >= 0 ? event => {
              event.preventDefault();
              setDragID(0);
              const sourceID = Number(event.dataTransfer.getData(routeDragType));
              const source = peers.findIndex(row => row.id === sourceID);
              if (source >= 0 && peer !== source) void alterRoute('move', sourceID, { dir: peer < source ? 'up' : 'down' }, Math.abs(peer - source));
            } : undefined}>
          {canBatch && <td className="select-cell"><input type="checkbox" aria-label={`${t('选择')} #${item.id}`} disabled={!mutable(item)} checked={selected.has(Number(item.id))} onChange={event => { const next = new Set(selected); event.target.checked ? next.add(Number(item.id)) : next.delete(Number(item.id)); setSelected(next); }} /></td>}
          {columns.map((column, index) => <td key={column.key} className={column.key === 'location' ? 'route-path-cell' : undefined}>{spec.resource === 'clients' && index === 0
            ? <div className="client-cell"><button className="icon-btn client-expand" aria-label={t(expanded ? '收起客户端信息' : '展开客户端信息')}
                aria-expanded={expanded} aria-controls={`client-info-${item.id}`} onClick={() => setExpandedClients(current => {
                  const next = new Set(current);
                  if (expanded) next.delete(item.id); else next.add(item.id);
                  return next;
                })}><ChevronDown /></button>{renderCell(item, column.key, column.kind, t)}</div>
            : renderCell(item, column.key, column.kind, t)}</td>)}<td className="resource-actions"><div className="row-actions">
        <button className="icon-btn" title={t('查看详情')} aria-label={t('查看详情')} onClick={() => void openItem(item)}><Eye /></button>
        {has('update') && (mutable(item) || localClient(item)) && <button className="icon-btn" title={t('编辑')} aria-label={t('编辑')} onClick={() => openEditor({ kind: 'edit', id: item.id })}><Edit3 /></button>}
        {spec.resource === 'clients' && actions.has('tunnels:list') && <button className="icon-btn" title={t('查看隧道')} aria-label={t('查看隧道')} onClick={() => navigateResource('tunnels', { client_id: item.id })}><NetworkIcon /></button>}
        {spec.resource === 'clients' && actions.has('hosts:list') && <button className="icon-btn" title={t('查看域名代理')} aria-label={t('查看域名代理')} onClick={() => navigateResource('hosts', { client_id: item.id })}><GlobeIcon /></button>}
        {spec.resource === 'clients' && (has('qrcode') || has('qrcode_generate')) && <button className="icon-btn" title={t('二维码')} aria-label={t('二维码')} onClick={() => setQRClient(item)}><QrCode /></button>}
        {spec.resource === 'clients' && mutable(item) && has('kick') && item.is_connect && <button className="icon-btn" title={t('强制下线')} aria-label={t('强制下线')} onClick={() => ask(item, 'kick')}><Unplug /></button>}
        {spec.resource === 'clients' && mutable(item) && has('upgrade') && item.can_update && <button className="btn" onClick={() => ask(item, 'upgrade')}>{t('升级客户端')}</button>}
        {(spec.resource === 'clients' && item.id > 0 || spec.resource === 'tunnels' && item.mode === 'secret') &&
          <button className="icon-btn" aria-label={t('连接命令')} title={t('连接命令')} onClick={() => setTool({ kind: 'launch', id: item.id })}><Terminal /></button>}
        {spec.resource === 'hosts' && has('match') && <button className="btn" onClick={() => { setRouteHost(item.host); setTool({ kind: 'routes', scheme: item.scheme, location: routeSamplePath(item.location) }); }}>{t('路由')}</button>}
        {routeLink && <a className="btn" href={routeLink} target="_blank" rel="noreferrer">{t('打开路由')}</a>}
        {peer >= 0 && peers.length > 1 && <div className="row-actions">
          <button type="button" className="btn route-grip" draggable={!busy}
            onDragStart={event => { event.dataTransfer.setData(routeDragType, String(item.id)); event.dataTransfer.effectAllowed = 'move'; setDragID(item.id); }}
            onDragEnd={() => setDragID(0)}
            onKeyDown={event => {
              if (event.key === 'ArrowUp' && peer > 0 || event.key === 'ArrowDown' && peer < peers.length - 1) {
                event.preventDefault();
                void alterRoute('move', item.id, { dir: event.key === 'ArrowUp' ? 'up' : 'down' });
              }
            }}>{t('拖动排序')}</button>
          <button type="button" className="icon-btn" title={t('上移')} aria-label={t('上移')} disabled={busy || peer === 0} onClick={() => void alterRoute('move', item.id, { dir: 'up' })}><ArrowUp /></button>
          <button type="button" className="icon-btn" title={t('下移')} aria-label={t('下移')} disabled={busy || peer === peers.length - 1} onClick={() => void alterRoute('move', item.id, { dir: 'down' })}><ArrowDown /></button>
        </div>}
        {item.subtree && <details className="route-reach"><summary>{t('继承范围')}</summary>
          <p>{t('继承到子域名')} · {item.inherited_hosts?.join(', ') || '—'}</p>
          {item.overriding_hosts?.length > 0 && <p>{t('覆盖的条目')} · {item.overriding_hosts.join(', ')}</p>}
          {item.subtree_exclude?.length > 0 && <ul>{item.subtree_exclude.map((host: string) => <li key={host}>{host}
            {has('exclude') && <button className="btn" disabled={busy} onClick={() => void alterRoute('exclude', item.id, { host, exclude: false })}>{t('恢复继承')}</button>}
          </li>)}</ul>}
        </details>}
        {spec.resource === 'clients' && <>{copy('复制验证密钥', item.verify_key)}{copy('复制地址', item.addr)}</>}
        {spec.resource === 'tunnels' && <>
          {copy('复制入口地址', ['tcp', 'udp'].includes(item.mode) && tunnelAddress(item, network.ip))}
          {copy('复制目标', item.target)}{copy('复制识别密钥', item.password)}{copy('复制验证密钥', item.client?.verify_key)}
        </>}
        {has('ping') && item.is_connect && resourceID(item) > 0 && <button className="btn" title={t('测试延迟')} aria-label={t('测试延迟')} disabled={pingResults[resourceID(item)] === '…'} onClick={() => void ping(item)}>
          <Activity />{pingResults[resourceID(item)] || ''}</button>}
        {(mutable(item) || localClient(item)) && has('clear') && <button className="icon-btn" title={t('重置流量')} aria-label={t('重置流量')} onClick={() => ask(item, 'clear')}><RotateCcw /></button>}
        {mutable(item) && has('start') && has('stop') && <button className="icon-btn" title={t(isEnabled(item, spec.resource) ? '停止' : '启动')} aria-label={t(isEnabled(item, spec.resource) ? '停止' : '启动')} onClick={() => ask(item, isEnabled(item, spec.resource) ? 'stop' : 'start')}>{isEnabled(item, spec.resource) ? <Square /> : <Play />}</button>}
        {canChangeStatus(item) && <button className="icon-btn" title={t(isEnabled(item, spec.resource) ? '停用' : '启用')} aria-label={t(isEnabled(item, spec.resource) ? '停用' : '启用')} onClick={() => ask(item, 'status')}>{isEnabled(item, spec.resource) ? <Ban /> : <Play />}</button>}
        {mutable(item) && has('delete') && <button className="icon-btn" title={t('删除')} aria-label={t('删除')} onClick={() => ask(item, 'delete')}><Trash2 /></button>}
        {!has('update') && !has('delete') && <MoreHorizontal />}
      </div></td></tr>
          {spec.resource === 'clients' && <tr className="client-info-row" id={`client-info-${item.id}`} hidden={!expanded}>
            <td colSpan={columns.length + (canBatch ? 2 : 1)}><dl className="detail-grid">
              <DetailRow label={t('备注')} value={item.remark || '—'} />
              <DetailRow label={t('版本')} value={item.version || '—'} />
              <DetailRow label={t('地址')} value={item.addr || '—'} />
              <DetailRow label={t('累计流量')} value={formatBytes(item.total_bytes)} />
            </dl></td>
          </tr>}
          </Fragment>;
        })}
      </Fragment>;
      })}
    </tbody></table>{!loading && items.length === 0 && <div className="empty"><Search /><div>{t('没有匹配的数据')}</div></div>}</div>
    <div className="pagination"><span>{total ? `${(page - 1) * pageSize + 1}-${Math.min(page * pageSize, total)} / ${total}` : `0 / 0`}</span><label>{t('每页')}<select value={pageSize} onChange={event => { setPageSize(Number(event.target.value)); setPage(1); }}><option value="10">10</option><option value="25">25</option><option value="50">50</option><option value="100">100</option></select></label><button className="icon-btn" disabled={page <= 1 || loading} onClick={() => setPage(value => Math.max(1, value - 1))} title={t('上一页')} aria-label={t('上一页')}><ChevronLeft /></button><strong>{page} / {pageCount}</strong><button className="icon-btn" disabled={page >= pageCount || loading} onClick={() => setPage(value => Math.min(pageCount, value + 1))} title={t('下一页')} aria-label={t('下一页')}><ChevronRight /></button></div>
    {details && <ResourceDetails spec={spec} initial={details} actions={actions}
      allowClear={has('clear') && (mutable(details) || localClient(details))}
      allowEdit={has('update') && (mutable(details) || localClient(details))}
      notify={notify} onChanged={() => void load(false, true)} onClose={() => setDetails(null)}
      onEdit={() => openEditor({ kind: 'edit', id: details.id })}
      onLaunch={() => { setDetails(null); setTool({ kind: 'launch', id: details.id }); }} />}
    {(tool?.kind === 'create' || tool?.kind === 'edit') &&
      <ResourceEditor tool={tool} resource={spec.resource} discovery={discovery} actions={actions}
        notify={notify} onClose={() => setTool(null)} onSaved={() => {
          setTool(null);
          void load(false, true);
        }} />}
    {tool?.kind === 'routes' && <HostRoutes actions={actions} hostname={routeHost} scheme={tool.scheme} initialPath={tool.location}
      clientID={clientFilter} onChanged={() => void load()} onClose={() => setTool(null)}
      onOverride={(host, scheme, location) => { setTool(null); openEditor({ kind: 'create', host, scheme, location, clientID: clientFilter }); }}
      onLocate={id => {
        if (!items.some(item => item.id === id)) {
          setHostEnabled('');
          setHostOnline('');
          setSearch(String(id));
          setPage(1);
        }
        setLocateID(id);
        setTool(null);
      }} />}
    {tool?.kind === 'launch' && <LaunchEditor resource={spec.resource} discovery={discovery} actions={actions} id={tool.id!} notify={notify} onClose={() => setTool(null)} />}
    {qrClient && <ClientQRCodeDrawer item={qrClient} actions={actions} onClose={() => setQRClient(null)} notify={notify} />}
    {confirm && <ConfirmDialog title={confirm.title} message={batchProgress ? t('处理中') + ' ' + batchProgress : confirm.message} danger={confirm.danger} busy={busy} onCancel={() => setConfirm(null)} onConfirm={() => void runAction()} />}
  </div>;
}

function ResourceDetails({ spec, initial, actions, allowClear, allowEdit, notify, onChanged, onLaunch, onEdit, onClose }: {
  spec: ResourceSpec; initial: AnyRecord; actions: Map<string, ActionEntry>; notify: Props['notify'];
  allowClear: boolean; allowEdit: boolean;
  onChanged: () => void; onLaunch: () => void; onEdit: () => void; onClose: () => void;
}) {
  const { t } = useI18n();
  const [item, setItem] = useState(initial);
  const [switches, setSwitches] = useState<AnyRecord>({});
  useEffect(() => {
    if (!actions.has(spec.resource + ':read') || spec.resource === 'tunnels' && (initial.generated || initial.read_only || initial.mode === 'service')) return;
    let current = true;
    void actionRequest(actions, spec.resource, 'read', { id: initial.id })
      .then(data => {
        if (!current || !data) return;
        setItem(adaptLegacyItem(spec.resource, normalizeLegacyKeys(data) as AnyRecord));
        setSwitches({});
      })
      .catch(error => { if (current) notify((error as Error).message, 'error'); });
    return () => { current = false; };
  }, [actions, initial, notify, spec.resource]);
  const canLaunch = spec.resource === 'clients' && item.id > 0 || spec.resource === 'tunnels' && item.mode === 'secret';
  const fields = ['verify_key', 'local_addr', 'install_id', 'platform', 'version', 'last_online_time', 'service_kind',
    'target_type', 'location_kind', 'effective_rank', 'regex_rank', 'inherited_by', 'now_conn', 'upload_rate', 'download_rate'];
  const [pending, setPending] = useState(false);
  const [clear, setClear] = useState<{ mode: string; label: string }>();
  async function clearLimit() {
    if (!clear || pending) return;
    setPending(true);
    try {
      notify((await actionRequest(actions, spec.resource, 'clear', { id: item.id }, { mode: clear.mode })).msg);
      onChanged();
    } catch (error) { notify((error as Error).message, 'error'); }
    finally { setPending(false); setClear(undefined); }
  }
  const toggleModes = item.mode === 'mixProxy' ?
    [['http', 'http_proxy', '启用 HTTP 代理'], ['socks5', 'socks5_proxy', '启用 SOCKS5']] : [];
  const clearModes: Array<[string, string]> = [['flow', '重置流量'], ['flow_limit', '清除流量上限'], ['time_limit', '清除到期限制']];
  if (spec.resource === 'clients') clearModes.push(['rate_limit', '清除速率上限'], ['conn_limit', '清除连接数限制'], ['tunnel_limit', '清除隧道数限制']);
  const canToggle = toggleModes.length > 0 && actions.has(spec.resource + ':start') && actions.has(spec.resource + ':stop');
  return <Drawer title={t('配置详情')} subtitle={`${t(spec.title)} #${item.id}`} onClose={onClose} busy={pending} footer={<>
    <button className="btn" disabled={pending} onClick={onClose}>{t('关闭')}</button>
    {canLaunch && <button className="btn" disabled={pending} onClick={onLaunch}>{t('连接命令')}</button>}
    {allowEdit && <button className="btn primary" disabled={pending} onClick={onEdit}><Edit3 />{t('编辑')}</button>}
    </>}>
    <div className="detail-sections">
    {(canToggle || allowClear) && <section className="detail-section"><h3>{t('快捷控制')}</h3><div className="control-list">
      {canToggle && toggleModes.map(([mode, field, label]) => <button className="control-item" key={mode} aria-label={t(label)} aria-pressed={!!(switches[field] ?? item[field])} disabled={pending}
        onClick={async () => {
          setPending(true);
          try {
            const result = await actionRequest(actions, spec.resource, (switches[field] ?? item[field]) ? 'stop' : 'start', { id: item.id }, { mode });
            setSwitches(value => ({ ...value, [field]: !(value[field] ?? item[field]) }));
            notify(result.msg);
            onChanged();
          } catch (error) { notify((error as Error).message, 'error'); }
          finally { setPending(false); }
        }}><span>{t(label)}</span><small className={`badge ${(switches[field] ?? item[field]) ? 'ok' : 'off'}`}>{t((switches[field] ?? item[field]) ? '已启用' : '已停用')}</small>{(switches[field] ?? item[field]) ? <Square /> : <Play />}</button>)}
      {allowClear && clearModes.map(([mode, label]) => <button className="control-item" key={mode} disabled={pending}
        onClick={() => setClear({ mode, label })}><span>{t(label)}</span><RotateCcw /></button>)}
    </div></section>}
    <section className="detail-section"><h3>{t('运行状态')}</h3>
    <dl className="detail-grid">{spec.columns.map(column => <DetailRow key={column.key} label={t(column.label)}
      value={renderCell(item, column.key, column.kind, t)} />)}
      {fields.filter(key => item[key] !== undefined && item[key] !== '').map(key => <DetailRow key={key} label={t(key)} value={String(item[key])} />)}
      {spec.resource === 'hosts' && item.scheme !== 'http' && <DetailRow label={t('HTTPS 模式')}
        value={t(item.https_just_proxy ? 'TLS 透传' : item.tls_offload ? 'TLS 卸载' : 'HTTPS 反向代理')} />}
    </dl>
    </section>
    {clear && <ConfirmDialog title={t(clear.label)} message={`${t(spec.title)} #${item.id}`} busy={pending}
      onCancel={() => setClear(undefined)} onConfirm={() => void clearLimit()} />}
    <RouteWarnings entries={item.route_warnings} />
    {item.connection_history && <details className="editor-group"><summary>{t('连接历史')}</summary>
      <pre className="console-output">{JSON.stringify(item.connection_history, null, 2)}</pre></details>}
    {item.link && <details className="editor-group"><summary>{t('连接详情')}</summary>
      <pre className="console-output">{JSON.stringify(item.link, null, 2)}</pre></details>}
    {item.shaped && <details className="editor-group"><summary>{t('流量整形')}</summary>
      <pre className="console-output">{JSON.stringify(item.shaped, null, 2)}</pre></details>}
    </div>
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

function DetailRow({ label, value }: { label: string; value: ReactNode }) {
  return <div><dt>{label}</dt><dd>{value}</dd></div>;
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
    const label = key === 'is_connect' ? (enabled ? '在线' : '离线') : (enabled ? '已启用' : '已停用');
    return <span className={`badge ${enabled ? 'ok' : 'off'}`}>{t(label)}</span>;
  }
  if (kind === 'bytes') return <span className="mono">{formatBytes(Number(value || 0), key.includes('rate'))}{key.includes('rate') && '/s'}</span>;
  if (kind === 'time') return formatDateTime(value, t('无限制'), { dateStyle: 'short', timeStyle: 'short' });
  if (kind === 'client') return String(item.client?.remark || value || '-');
  if (kind === 'mono' || kind === 'id' || kind === 'number') return <span className="mono">{String(value ?? '-')}</span>;
  if (kind === 'mode') return <span className="badge mode-badge">{modeLabel(key === 'mode' ? proxyMode(value, !!item.http_proxy, !!item.socks5_proxy) : value, t)}</span>;
  return String(value ?? '-');
}

function modeLabel(value: unknown, t: (value: string) => string) {
  const option = tunnelModeOptions.find(item => String(item.value) === String(value));
  return option ? t(option.label) : String(value || '-');
}

function resourceID(item: AnyRecord) {
  return Number(item.id ?? item.ID ?? 0);
}

function siteKey(row: AnyRecord) {
  return String(row.host || '').trim().toLowerCase().replace(/\.$/, '');
}

function tunnelAddress(item: AnyRecord, serverIP = '') {
  const ip = item.server_ip && !['0.0.0.0', '::'].includes(item.server_ip) ? String(item.server_ip) : serverIP;
  const host = ip.includes(':') && !ip.startsWith('[') ? `[${ip}]` : ip;
  return host ? `${host}:${item.port}` : item.port;
}

function routeSamplePath(location = '/') {
  const path = location.trim().replace(/^(?:\^~|=)\s*/, '');
  return path.startsWith('/') ? path : '/';
}

function siteURL(site: string, scheme: string, network: AnyRecord, location?: string) {
  if (!/^[a-z0-9\p{L}][a-z0-9.\p{L}-]*$/iu.test(site)) return '';
  const https = scheme === 'https' || scheme !== 'http' && network.httpsEnabled;
  const port = Number(https ? network.httpsAccessPort : network.httpAccessPort);
  return `${https ? 'https' : 'http'}://${site}${port && port !== (https ? 443 : 80) ? ':' + port : ''}${routeSamplePath(location)}`;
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

function updateHashQuery(resource: string, values: Record<string, string | number>) {
  const raw = window.location.hash.replace(/^#\/?/, '');
  const page = raw.split('?')[0];
  if (page !== resource) return;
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
