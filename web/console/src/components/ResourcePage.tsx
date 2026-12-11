import { Activity, ArrowDown, ArrowUp, Ban, ChevronDown, Edit3, ExternalLink, GripVertical, Eye, Globe2 as GlobeIcon, MoreHorizontal, Network as NetworkIcon, Play, Plus, QrCode, RotateCcw, Search, Square, Terminal, Trash2, Unplug, X } from 'lucide-react';
import { Fragment, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { actionRequest, normalizeLegacyKeys, pageData, request, requestBlob } from '../lib/api';
import CopyButton from './CopyButton';
import { creatableTunnelModes, pipeColumns, proxyMode, tunnelModeOptions, type ResourceSpec, type ResourceColumn } from '../lib/resources';
import { useI18n } from '../lib/i18n';
import type { ActionEntry, AnyRecord, Discovery, ResourceList } from '../lib/types';
import Pagination, { readPageSize } from './Pagination';
import ColumnPicker from './ColumnPicker';
import ClientPicker from './ClientPicker';
import SinglePicker from './SinglePicker';
import HostInheritance from './HostInheritance';
import HostRoutes from './HostRoutes';
import LaunchEditor, { LaunchSummary } from './LaunchEditor';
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
  const [pingResults, setPingResults] = useState<Record<number, number | 'pending' | 'failed'>>({});
  const [network, setNetwork] = useState<AnyRecord>({});
  const [hostClients, setHostClients] = useState<AnyRecord[]>([]);
  const [siteRows, setSiteRows] = useState<AnyRecord[]>([]);
  const [sitePanel, setSitePanel] = useState<{ name: string; scheme: string }>();
  const [moreSite, setMoreSite] = useState<{ name: string; scheme: string }>();
  const [expandedSites, setExpandedSites] = useState<Set<string>>(new Set());
  const [traffic, setTraffic] = useState<AnyRecord>();
  const [locateID, setLocateID] = useState(0);
  const [routeRevision, setRouteRevision] = useState(0);
  const [dragID, setDragID] = useState(0);
  const siteTrigger = useRef<HTMLElement | null>(null);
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
    const defaults = spec.columns.filter(column => !column.optional).map(column => column.key);
    const available = spec.columns.map(column => column.key);
    try {
      const stored = JSON.parse(localStorage.getItem('nps-columns-' + spec.resource) || 'null');
      const keys = Array.isArray(stored) && spec.resource === 'tunnels' ? [...stored, 'status', 'client_connected'] : Array.isArray(stored) ? stored : stored?.keys;
      const valid = Array.isArray(keys) ? available.filter(key => keys.includes(key)) : [];
      return valid.length ? valid : defaults;
    } catch { return defaults; }
  });
  const columns = spec.columns.filter(column => columnKeys.includes(column.key));
  const [page, setPage] = useState(readPage(initialQuery));
  const [pageSize, setPageSize] = useState(readPageSize(initialQuery.get('limit')));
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
      const grouped = spec.resource === 'hosts';
      const services = spec.resource === 'tunnels' && tunnelMode === 'service';
      const localSort = sort.startsWith('local:') || services;
      const all = grouped || localSort || spec.resource === 'clients' && !discovery.session.is_admin;
      const localFilter = grouped || services;
      const offset = (page - 1) * pageSize;
      const params = new URLSearchParams({ offset: String(all ? 0 : offset), limit: String(all ? 0 : pageSize), order });
      if (search.trim() && !localFilter) params.set('search', search.trim());
      if (!localSort && (sort || grouped)) params.set('sort', sort || 'route');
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
      if (localSort || all && spec.resource === 'clients' && sort) {
        const column = spec.columns.find(column => sortFieldForResource(spec.resource, column) === sort);
        if (column) sortRows(rows, column, order);
      }
      const end = pageSize ? offset + pageSize : undefined;
      if (grouped) {
        setSiteRows(rows);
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
        const visibleSites = [...sites.values()].slice(offset, end);
        setItems(visibleSites.flatMap(rows => sort ? rows : rows.sort((a, b) => (a.effective_rank || 0) - (b.effective_rank || 0))));
        setTotal(sites.size);
      } else {
        const query = search.trim().toLowerCase();
        const matches = services && query ? rows.filter(row => [row.remark, row.target, row.service_kind]
          .some(value => String(value ?? '').toLowerCase().includes(query))) : rows;
        setItems(all ? matches.slice(offset, end) : matches);
        setTotal(all || Array.isArray(data) ? matches.length : Number(data.total ?? list.length));
      }
      if (!silent) setSelected(new Set());
    } catch (error) { if (!silent && generation === listRequest.current) notify((error as Error).message, 'error'); }
    finally { if (generation === listRequest.current) setLoading(false); }
  }, [actions, clientFilter, discovery.session.is_admin, hostOnline, hostEnabled, tunnelMode, notify, order, page, pageSize, search, sort, spec]);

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
      setPage(readPage(query));
      setPageSize(readPageSize(query.get('limit')));
      setSort(query.get('sort') || '');
      setOrder(query.get('order') || 'asc');
    }
    window.addEventListener('hashchange', syncQuery);
    return () => window.removeEventListener('hashchange', syncQuery);
  }, [spec.resource]);
  useEffect(() => {
    if (!live || refreshing || tool || details || sitePanel || moreSite || qrClient || confirm) return;
    const timer = window.setInterval(() => { if (!document.hidden) void load(true); }, 5000);
    return () => window.clearInterval(timer);
  }, [live, load, refreshing, tool, details, sitePanel, moreSite, qrClient, confirm]);
  useEffect(() => { if (spec.resource !== 'hosts') localStorage.setItem('nps-columns-' + spec.resource, JSON.stringify({ keys: columnKeys, version: 3 })); }, [columnKeys, spec.resource]);
  useEffect(() => {
    if (!locateID || loading || tool || details) return;
    const item = items.find(item => item.id === locateID);
    const row = document.getElementById(spec.resource === 'hosts' && item ? `site-${siteKey(item)}` : `resource-${locateID}`);
    if (!row) return;
    row.scrollIntoView({ block: 'center' });
    (row.querySelector<HTMLButtonElement>('.site-expand') ?? row).focus({ preventScroll: true });
    setLocateID(0);
  }, [items, loading, locateID, tool, details, spec.resource]);
  useEffect(() => {
    if (spec.resource === 'clients') return;
    let active = true;
    void pageData(discovery, spec.resource === 'hosts' ? 'index/hostlist' : 'index/add')
      .then(data => { if (active) setNetwork(data); }).catch(() => {});
    return () => { active = false; };
  }, [discovery, spec.resource]);
  const groups = new Map<string, AnyRecord[]>();
  if (spec.resource === 'hosts') {
    for (const item of items) {
      const key = siteKey(item);
      const group = groups.get(key) ?? [];
      group.push(item);
      groups.set(key, group);
    }
  }
  const mutable = (item: AnyRecord) => !item.read_only && !item.no_store && resourceID(item) > 0 &&
    (spec.resource !== 'tunnels' || item.mode !== 'service' && !item.generated);
  const localClient = (item: AnyRecord) => spec.resource === 'clients' && discovery.session.is_admin && resourceID(item) < 0 && !item.read_only;
  const canChangeStatus = (item: AnyRecord) => has('status') &&
    (mutable(item) || localClient(item) && resourceID(item) === -1 && !item.no_store);
  const orderRoutes = has('move') && !clientFilter;

  async function alterRoute(action: 'move' | 'exclude', id: number, params: AnyRecord, steps = 1) {
    if (performing.current) return;
    performing.current = true;
    setBusy(true);
    try {
      for (let step = 0; step < steps; step++) await actionRequest(actions, 'hosts', action, { id }, params);
      setRouteRevision(value => value + 1);
    } catch (error) { notify((error as Error).message, 'error'); }
    finally {
      await load(false, true);
      performing.current = false;
      setBusy(false);
    }
  }

  function toggleSort(column: ResourceColumn) {
    setPage(1);
    const field = sortFieldForResource(spec.resource, column);
    if (sort === field) setOrder(value => value === 'asc' ? 'desc' : 'asc');
    else { setSort(field); setOrder('asc'); }
  }

  const createMode = creatableTunnelModes.some(mode => mode.value === tunnelMode) &&
    (tunnelMode !== 'tcpTrans' || discovery.features.transparent_tcp) ? tunnelMode : 'tcp';

  function openEditor(editor: ResourceTool) {
    setDetails(null);
    setTool(editor);
  }

  function locateRoute(id: number) {
    const siteRule = siteRows.find(item => item.id === id);
    if (spec.resource === 'hosts' && siteRule) {
      setMoreSite(undefined);
      setSitePanel({ name: siteRule.host, scheme: siteRule.scheme });
      setTool(null);
      requestAnimationFrame(() => document.getElementById(`site-rule-${id}`)?.focus());
      return;
    }
    if (!items.some(item => item.id === id)) {
      setClientFilter('');
      setHostEnabled('');
      setHostOnline('');
      setSearch(String(id));
      setPage(1);
    }
    setLocateID(id);
    setTool(null);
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
        if (batch && (!mutable(item) || action === 'start' && settled === true || action === 'stop' && settled === false)) {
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
          failures.push(`#${item.id}: ${t(controller.signal.aborted ? '请求超时' : (error as Error).message)}`);
        } finally { window.clearTimeout(timer); }
      }
      const summary = t('成功 {success} · 失败 {failed} · 跳过 {skipped}')
        .replace('{success}', String(succeeded)).replace('{failed}', String(failures.length)).replace('{skipped}', String(skipped));
      notify(batch ? [summary, ...failures].join('\n') : failures[0] || t(action === 'delete' ? '已删除' : '操作完成'),
        failures.length ? 'error' : 'success');
      setConfirm(null);
      await load(false, spec.resource === 'hosts');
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
    setPingResults(results => ({ ...results, [id]: 'pending' }));
    try {
      const data = await actionRequest(actions, spec.resource, 'ping', { id });
      const rtt = data.item?.rtt ?? data.rtt;
      setPingResults(results => ({ ...results, [id]: typeof rtt === 'number' && rtt >= 0 ? rtt : 'failed' }));
    } catch {
      setPingResults(results => ({ ...results, [id]: 'failed' }));
    } finally { pings.current.delete(id); }
  }

  function copy(label: string, value: unknown) {
    return value ? <CopyButton label={label} value={String(value)} notify={notify} /> : null;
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
  function selectPageRows(checked: boolean) {
    const next = new Set(selected);
    for (const item of selectable) {
      if (checked) next.add(Number(item.id));
      else next.delete(Number(item.id));
    }
    setSelected(next);
  }
  const pingable = items.filter(item => item.is_connect && resourceID(item) > 0);
  const pingBusy = pingable.some(item => pingResults[resourceID(item)] === 'pending');
  const showConnection = columns.some(column => column.key === 'is_connect');
  const hostList = spec.resource === 'hosts';
  const siteColumns = ['host', 'target', 'is_close'].flatMap(key => spec.columns.filter(column => column.key === key));
  const listColumns = hostList ? siteColumns : columns;
  const panelRows = sitePanel ? siteRows.filter(row => siteKey(row) === siteKey({ host: sitePanel.name })) : [];
  const panelPeers = orderRoutes ? panelRows.filter(row => row.location_kind === 'regex').sort((a, b) => a.regex_rank - b.regex_rank) : [];
  const panelSources = sitePanel ? [...new Set(siteRows.filter(row => row.inherited_hosts?.some((host: string) =>
    siteKey({ host }) === siteKey({ host: sitePanel.name }))).map(row => row.host))] : [];

  function closeSite() {
    setSitePanel(undefined);
    setMoreSite(undefined);
    requestAnimationFrame(() => {
      const trigger = siteTrigger.current;
      (trigger?.isConnected ? trigger : searchInput.current)?.focus({ preventScroll: true });
      siteTrigger.current = null;
    });
  }

  function openSite(item: AnyRecord, trigger: HTMLElement) {
    siteTrigger.current = trigger;
    setSitePanel({ name: item.host, scheme: item.scheme });
  }

  function canManageRule(item: AnyRecord) {
    return mutable(item) && (has('delete') || has('clear') || has('start') && has('stop') || canChangeStatus(item));
  }

  const moreRows = moreSite ? siteRows.filter(row => siteKey(row) === siteKey({ host: moreSite.name })) : [];

  function openSiteRoutes(item: AnyRecord, location?: string) {
    setRouteHost(item.host);
    setTool({ kind: 'routes', scheme: item.scheme, location: location === undefined ? undefined : routeSamplePath(location) });
  }

  return <div className={`page-enter resource-page resource-${spec.resource}`}>
    <header className="page-header"><div><h1>{t(spec.title)}</h1><p>{t(spec.description)}</p></div><div className="page-actions">
      <RefreshControls auto={{ running: live, toggle: () => setLive(value => !value) }} loading={refreshing}
        onRefresh={async () => {
          setRefreshing(true);
          try { await load(false, true); }
          finally { setRefreshing(false); }
        }} />
      {!hostList && <ColumnPicker columns={spec.columns} visible={columnKeys}
        onChange={(key, checked) => setColumnKeys(keys => checked ? [...keys, key] : keys.filter(value => value !== key))} />}
      {spec.resource === 'clients' && has('clear') && <button className="btn" onClick={() => ask({ id: 0, remark: t('全部客户端') }, 'clear')}><RotateCcw />{t('全部重置流量')}</button>}
      {clientManagement && has('ping') && <button className="icon-btn" title={t('测试可见客户端')} aria-label={t('测试可见客户端')}
        aria-busy={pingBusy} disabled={!pingable.length || pingBusy}
        onClick={() => void Promise.all(pingable.map(ping))}><Activity className={pingBusy ? 'spin' : undefined} /></button>}
      {spec.resource === 'hosts' && has('match') && <button className="icon-btn" title={t('路由命中测试')} aria-label={t('路由命中测试')} onClick={() => { setRouteHost(''); setTool({ kind: 'routes' }); }}><Search /></button>}
      {has('create') && <button className="btn primary" onClick={() => openEditor({ kind: 'create', mode: spec.resource === 'tunnels' ? createMode : undefined, clientID: clientFilter })}><Plus />{t('新增')}</button>}
    </div></header>
    {traffic && discovery.session.is_admin && <section className="panel traffic-panel" aria-label={t('服务端转发流量')}>
      <header><strong>{t('服务端转发流量')}</strong><span>{t('全部客户端')}</span></header>
      <dl className="traffic-metrics">
        <DetailRow label={t('接收')} value={`${formatBytes(traffic.in)} · ${formatBytes(traffic.inBps)}/s`} />
        <DetailRow label={t('发送')} value={`${formatBytes(traffic.out)} · ${formatBytes(traffic.outBps)}/s`} />
        <DetailRow label={t('累计流量')} value={formatBytes(traffic.in + traffic.out)} />
        <DetailRow label={t('服务端实际流量')} value={formatBytes((traffic.in + traffic.out) * 2)} />
        <DetailRow label={t('全局速率上限')} value={traffic.limit ? formatBytes(traffic.limit) + '/s' : t('无限制')} />
      </dl>
    </section>}
    <div className="toolbar"><div className="search"><Search /><input ref={searchInput} value={search} onChange={event => { setSearch(event.target.value); setPage(1); }} placeholder={language === 'en' ? `Search ${t(spec.title).toLowerCase()}` : `搜索${spec.title}`} aria-label={language === 'en' ? `Search ${t(spec.title).toLowerCase()}` : `搜索${spec.title}`} /></div>
      {(spec.resource === 'tunnels' || spec.resource === 'hosts') && <ClientPicker actions={actions} value={clientFilter}
        fallback={hostClients.map(client => ({ value: String(client.id), label: client.remark ? `${client.id} · ${client.remark}` : String(client.id) }))}
        onChange={value => { setClientFilter(value); setPage(1); }} />}
      {spec.resource === 'tunnels' && <SinglePicker label={t('模式筛选')} value={tunnelMode}
        options={[{ value: '', label: t('全部模式') }, ...tunnelModeOptions
          .filter(option => option.value !== 'clientlink' || discovery.session.is_admin)
          .map(option => ({ value: option.value, label: t(option.label) }))]}
        onChange={value => { setModeFilter(value); setPage(1); }} />}
      {spec.resource === 'hosts' && <>
        <SinglePicker label={t('连接状态')} value={hostOnline}
          options={[{ value: '', label: t('全部连接状态') }, { value: 'online', label: t('在线') }, { value: 'offline', label: t('离线') }]}
          onChange={value => { setHostOnline(value); setPage(1); }} />
        <SinglePicker label={t('启用状态')} value={hostEnabled}
          options={[{ value: '', label: t('全部启用状态') }, { value: 'enabled', label: t('已启用') }, { value: 'disabled', label: t('已停用') }]}
          onChange={value => { setHostEnabled(value); setPage(1); }} />
      </>}
      <div className="mobile-list-controls">
        {canBatch && <label><input type="checkbox" aria-label={t('选择全部')} checked={allFilteredSelected} onChange={event => selectPageRows(event.target.checked)} /> {t('选择全部')}</label>}
        <SinglePicker label={t('排序方式')} value={sort} options={[{ value: '', label: t('默认顺序') },
          ...listColumns.map(column => ({ value: sortFieldForResource(spec.resource, column), label: t(column.label) }))]}
          onChange={value => { setSort(value); setOrder('asc'); setPage(1); }} />
        {sort && <button className="btn" type="button" onClick={() => { setOrder(value => value === 'asc' ? 'desc' : 'asc'); setPage(1); }}>
          {order === 'asc' ? <ArrowUp /> : <ArrowDown />}{t(order === 'asc' ? '升序' : '降序')}
        </button>}
      </div>
      <span className="toolbar-count">{loading ? t('载入中') : `${total} ${t('项')}`}</span></div>
    {canBatch && selectedItems.length > 0 && <div className="bulk-bar"><strong>{selectedItems.length} {t('项已选择')}</strong><div className="bulk-actions">
      {(has('status') || has('start') && has('stop')) && <><button className="btn" onClick={() => askBatch('start')}><Play />{t('启动')}</button><button className="btn" onClick={() => askBatch('stop')}><Square />{t('停止')}</button></>}
      {has('clear') && <button className="btn" onClick={() => askBatch('clear')}><RotateCcw />{t('重置流量')}</button>}
      {has('delete') && <button className="btn danger" onClick={() => askBatch('delete')}><Trash2 />{t('删除')}</button>}
      <button className="icon-btn" onClick={() => setSelected(new Set())} title={t('取消选择')} aria-label={t('取消选择')}><X /></button>
    </div></div>}
    <div className="table-wrap resource-table"><table><thead><tr>{canBatch && <th className="select-cell"><input type="checkbox" aria-label={t('选择全部')} checked={allFilteredSelected} onChange={event => selectPageRows(event.target.checked)} /></th>}{listColumns.map(column => <th key={column.key} data-field={column.key} aria-sort={sort === sortFieldForResource(spec.resource, column) ? order === 'asc' ? 'ascending' : 'descending' : undefined}><button className="sort-button" type="button"
      title={column.kind === 'pipe' ? t('按首条管道排序') : undefined} onClick={() => toggleSort(column)}>{t(column.label)}{sort === sortFieldForResource(spec.resource, column) && (order === 'asc' ? <ArrowUp size={12} /> : <ArrowDown size={12} />)}</button></th>)}<th aria-label={t('操作')} /></tr></thead><tbody>
      {loading ? Array.from({ length: 6 }, (_, index) => <tr key={index}>{[...(canBatch ? [{ key: '_select' }] : []), ...listColumns, { key: '_action' }].map(column => <td key={column.key}><div className="skeleton">loading</div></td>)}</tr>) : hostList ? [...groups].map(([site, rows]) => {
        const item = rows[0];
        const selectableRules = rows.filter(mutable);
        const selectedCount = selectableRules.filter(rule => selected.has(rule.id)).length;
        const targets = [...new Set(rows.flatMap(row => String(row.target || '').split(/\s+/).filter(Boolean)))];
        const enabledCount = rows.filter(row => !row.is_close).length;
        const editable = has('update') && rows.some(mutable) || has('create');
        const additional = Boolean(siteURL(site, item.scheme, network)) || has('match') || rows.some(canManageRule);
        const expanded = expandedSites.has(site);
        const summaryID = `site-paths-${site}`;
        const expandLabel = `${t(expanded ? '收起路径规则' : '展开路径规则')} · ${item.host}`;
        const label = editable ? '编辑' : '查看详情';
        const SiteIcon = editable ? Edit3 : Eye;
        return <Fragment key={site}><tr id={`site-${site}`} className="host-site-row">
          {canBatch && <td className="select-cell"><input type="checkbox" aria-label={`${t('选择')} ${item.host}`}
            disabled={!selectableRules.length} checked={selectedCount > 0 && selectedCount === selectableRules.length}
            ref={node => { if (node) node.indeterminate = selectedCount > 0 && selectedCount < selectableRules.length; }}
            onChange={event => {
              const checked = event.target.checked;
              setSelected(current => {
                const next = new Set(current);
                for (const rule of selectableRules) {
                  if (checked) next.add(rule.id); else next.delete(rule.id);
                }
                return next;
              });
            }} /></td>}
          <td data-field="host" className="cell-title"><div className="site-identity">
            <button type="button" className="icon-btn site-expand" title={expandLabel} aria-label={expandLabel}
              aria-expanded={expanded} aria-controls={summaryID} onClick={() => setExpandedSites(current => {
                const next = new Set(current);
                if (next.has(site)) next.delete(site); else next.add(site);
                return next;
              })}><ChevronDown aria-hidden="true" /></button>
            <span>{item.host}</span>
          </div></td>
          <td data-field="target"><span className="host-target mono" title={targets.join(', ')}>{targets[0] || '—'}</span>
            {targets.length > 1 && <span className="host-target-count">+{targets.length - 1}</span>}</td>
          <td data-field="is_close"><span className={`badge ${enabledCount === rows.length ? 'ok' : enabledCount ? 'warn' : 'off'}`}>
            {t(enabledCount === rows.length ? '已启用' : enabledCount ? '部分启用' : '已停用')}</span></td>
          <td className="resource-actions"><div className="row-actions">
            <button type="button" className="icon-btn" title={t(label)} aria-label={t(label)} onClick={event => openSite(item, event.currentTarget)}><SiteIcon /></button>
            {additional && <button type="button" className="icon-btn" title={t('更多操作')} aria-label={t('更多操作')}
              onClick={event => {
                siteTrigger.current = event.currentTarget;
                setMoreSite({ name: item.host, scheme: item.scheme });
              }}><MoreHorizontal /></button>}
          </div></td>
        </tr>
        <tr id={summaryID} className="site-path-summary" hidden={!expanded}>
          <td colSpan={canBatch ? 5 : 4}><ul aria-label={t('路径规则')}>
            {expanded && rows.map(rule => <li key={rule.id}>
              <strong className="mono">{String(rule.location || '').trim() || '/'}</strong>
              <span className="site-path-scheme">{rule.scheme}</span>
              <span className="mono">{rule.target || '—'}</span>
            </li>)}
          </ul></td>
        </tr></Fragment>;
      }) : items.map(item => {
          const tunnelLinks = spec.resource === 'tunnels' ? tunnelTestLinks(item, network.ip) : [];
          const expanded = expandedClients.has(item.id);
          const result = pingResults[resourceID(item)];
          const testing = result === 'pending';
          const latencyValue = typeof result === 'number' ? `${result}ms` : result === 'failed' ? t('失败') : '';
          const pingLabel = latencyValue ? `${t('测试延迟')} · ${latencyValue}` : t('测试延迟');
          const latency = has('ping') && item.is_connect && resourceID(item) > 0 && <button type="button" className="icon-btn client-latency"
            title={pingLabel} aria-label={pingLabel} aria-busy={testing} aria-disabled={testing || undefined} onClick={() => void ping(item)}>
            <span role="status">{testing ? '…' : latencyValue}</span>{!testing && !latencyValue && <Activity aria-hidden="true" />}
          </button>;
          const additionalActions = <>
            {(mutable(item) || localClient(item)) && has('clear') && <button className="icon-btn" title={t('重置流量')} aria-label={t('重置流量')} onClick={() => ask(item, 'clear')}><RotateCcw /></button>}
            {mutable(item) && has('start') && has('stop') && <button className="icon-btn" title={t(isEnabled(item, spec.resource) ? '停止' : '启动')} aria-label={t(isEnabled(item, spec.resource) ? '停止' : '启动')} onClick={() => ask(item, isEnabled(item, spec.resource) ? 'stop' : 'start')}>{isEnabled(item, spec.resource) ? <Square /> : <Play />}</button>}
            {canChangeStatus(item) && <button className="icon-btn" title={t(isEnabled(item, spec.resource) ? '停用' : '启用')} aria-label={t(isEnabled(item, spec.resource) ? '停用' : '启用')} onClick={() => ask(item, 'status')}>{isEnabled(item, spec.resource) ? <Ban /> : <Play />}</button>}
            {mutable(item) && has('delete') && <button className="icon-btn" title={t('删除')} aria-label={t('删除')} onClick={() => ask(item, 'delete')}><Trash2 /></button>}
          </>;
          return <Fragment key={item.mode === 'service' ? `${item.client_id}/${item.service_kind}/${item.service_name}` : item.id}><tr id={`resource-${item.id}`} tabIndex={-1}>
          {canBatch && <td className="select-cell"><input type="checkbox" aria-label={`${t('选择')} #${item.id}`} disabled={!mutable(item)} checked={selected.has(Number(item.id))} onChange={event => { const next = new Set(selected); event.target.checked ? next.add(Number(item.id)) : next.delete(Number(item.id)); setSelected(next); }} /></td>}
          {columns.map((column, index) => <td key={column.key} data-field={column.key} data-label={t(column.label)}>{spec.resource === 'clients' && index === 0
            ? <div className="client-cell"><button className="icon-btn client-expand" aria-label={t(expanded ? '收起客户端信息' : '展开客户端信息')}
                aria-expanded={expanded} aria-controls={`client-info-${item.id}`} onClick={() => setExpandedClients(current => {
                  const next = new Set(current);
                  if (expanded) next.delete(item.id); else next.add(item.id);
                  return next;
                })}><ChevronDown /></button>{renderCell(item, column.key, column.kind, t)}</div>
            : spec.resource === 'clients' && column.key === 'is_connect' ? <div className="client-connection">{renderCell(item, column.key, column.kind, t)}
                {latency}
              </div>
            : renderCell(item, column.key, column.kind, t)}</td>)}<td className="resource-actions"><div className="row-actions">
        <button className="icon-btn" title={t('查看详情')} aria-label={t('查看详情')} onClick={() => void openItem(item)}><Eye /></button>
        {has('update') && (mutable(item) || localClient(item)) && <button className="icon-btn" title={t('编辑')} aria-label={t('编辑')} onClick={() => openEditor({ kind: 'edit', id: item.id })}><Edit3 /></button>}
        {spec.resource === 'clients' && actions.has('tunnels:list') && <button className="icon-btn" title={t('查看隧道')} aria-label={t('查看隧道')} onClick={() => navigateResource('tunnels', { client_id: item.id })}><NetworkIcon /></button>}
        {spec.resource === 'clients' && actions.has('hosts:list') && <button className="icon-btn" title={t('查看域名代理')} aria-label={t('查看域名代理')} onClick={() => navigateResource('hosts', { client_id: item.id })}><GlobeIcon /></button>}
        {spec.resource === 'clients' && (has('qrcode') || has('qrcode_generate')) && <button className="icon-btn" title={t('二维码')} aria-label={t('二维码')} onClick={() => setQRClient(item)}><QrCode /></button>}
        {spec.resource === 'clients' && mutable(item) && has('kick') && item.is_connect && <button className="icon-btn" title={t('强制下线')} aria-label={t('强制下线')} onClick={() => ask(item, 'kick')}><Unplug /></button>}
        {spec.resource === 'clients' && mutable(item) && has('upgrade') && item.can_update && <button className="btn" onClick={() => ask(item, 'upgrade')}>{t('升级客户端')}</button>}
        {launchAvailable(discovery, spec.resource, item) &&
          <button className="icon-btn" aria-label={t('连接命令')} title={t('连接命令')} onClick={() => setTool({ kind: 'launch', id: item.id })}><Terminal /></button>}
        {spec.resource === 'clients' && <>{copy('复制验证密钥', !item.no_store && item.verify_key)}{copy('复制地址', item.addr)}</>}
        {spec.resource === 'tunnels' && <>
          {copy('复制入口地址', ['tcp', 'udp'].includes(item.mode) && tunnelAddress(item, network.ip))}
          {copy('复制目标', item.target)}{copy('复制识别密钥', item.mode === 'secret' && item.password)}
          {copy('复制验证密钥', !item.client?.no_store && item.client?.verify_key)}
          {tunnelLinks.map(({ href, label }) => <a key={href} className="btn" href={href} target="_blank" rel="noreferrer">{t(label)}</a>)}
        </>}
        {!showConnection && latency}
        {additionalActions}{!has('update') && !has('delete') && <MoreHorizontal />}
      </div></td></tr>
          {spec.resource === 'clients' && <tr className="client-info-row" id={`client-info-${item.id}`} hidden={!expanded}>
            <td colSpan={columns.length + (canBatch ? 2 : 1)}>
              {expanded && <><ResourceMetrics item={item} spec={spec} includeIdentity={false} /><ClientDiagnostics item={item} /></>}
            </td>
          </tr>}
          </Fragment>;
      })}
    </tbody></table>{!loading && items.length === 0 && <div className="empty"><Search /><div>{t('没有匹配的数据')}</div></div>}</div>
    <Pagination page={page} size={pageSize} total={total} loading={loading} setPage={setPage} setSize={setPageSize} />
    {sitePanel && !tool && !details && !confirm && <Drawer key={sitePanel.name} title={t('站点配置')}
      subtitle={sitePanel.name} onClose={closeSite} footer={<button type="button" className="btn" onClick={closeSite}>{t('关闭')}</button>}>
      <div className="site-panel">
        <div className="site-panel-toolbar">
          <h3>{t('路径规则')} ({panelRows.length})</h3>
          <div className="row-actions">
            {has('create') && <button className="btn primary" onClick={() => openEditor({ kind: 'create', host: sitePanel.name,
              scheme: sitePanel.scheme, clientID: clientFilter || (panelRows[0] ? String(panelRows[0].client_id || '') : '') })}><Plus />{t('添加该站点路由')}</button>}
          </div>
        </div>
        {!panelRows.length && <p className="cell-sub">{t('此站点没有路径规则')}</p>}
        {panelRows.map(item => {
          const peer = panelPeers.indexOf(item);
          const canReorder = peer >= 0 && panelPeers.length > 1;
          return <section key={item.id} id={`site-rule-${item.id}`} tabIndex={-1} className={`site-panel-rule ${dragID && canReorder ? 'route-drop-target' : ''}`}
            onDragOver={canReorder ? event => { if (event.dataTransfer.types.includes(routeDragType)) event.preventDefault(); } : undefined}
            onDrop={canReorder ? event => {
              event.preventDefault();
              setDragID(0);
              const sourceID = Number(event.dataTransfer.getData(routeDragType));
              const source = panelPeers.findIndex(row => row.id === sourceID);
              if (source >= 0 && source !== peer) void alterRoute('move', sourceID, { dir: peer < source ? 'up' : 'down' }, Math.abs(peer - source));
            } : undefined}>
            <div className="site-panel-rule-head">
              <div><strong className="mono">{String(item.location || '').trim() || '/'}</strong>
                <p className="cell-sub">#{item.id} · {item.scheme}{item.client?.remark ? ` · ${item.client.remark}` : ''}{item.remark ? ` · ${item.remark}` : ''}</p></div>
              <div className="row-actions">
                {renderCell(item, 'is_close', 'inverseOnline', t)}
                <button className="icon-btn" title={t('查看详情')} aria-label={t('查看详情')} onClick={() => openItem(item)}><Eye /></button>
                {has('update') && mutable(item) && <button className="icon-btn" title={t('编辑')} aria-label={t('编辑')} onClick={() => openEditor({ kind: 'edit', id: item.id })}><Edit3 /></button>}
              </div>
            </div>
            <div className="site-panel-rule-target mono">{item.target || '—'}</div>
            <RouteWarnings entries={item.route_warnings} />
            {item.subtree && <details className="route-reach"><summary>{t('继承范围')}</summary>
              <p>{t('继承到子域名')} · {item.inherited_hosts?.join(', ') || '—'}</p>
              {item.overriding_hosts?.length > 0 && <p>{t('覆盖的条目')} · {item.overriding_hosts.join(', ')}</p>}
              {item.subtree_exclude?.length > 0 && <ul>{item.subtree_exclude.map((host: string) => <li key={host}>{host}
                {has('exclude') && mutable(item) && <button className="btn" disabled={busy} onClick={() => void alterRoute('exclude', item.id, { host, exclude: false })}>{t('恢复继承')}</button>}
              </li>)}</ul>}
            </details>}
            {canReorder && <div className="row-actions site-panel-rule-actions">
                <button type="button" className="icon-btn route-grip" title={t('拖动排序')} aria-label={t('拖动排序')} disabled={busy} draggable={!busy}
                  onDragStart={event => { event.dataTransfer.setData(routeDragType, String(item.id)); event.dataTransfer.effectAllowed = 'move'; setDragID(item.id); }}
                  onDragEnd={() => setDragID(0)}><GripVertical /></button>
                <button type="button" className="icon-btn" title={t('上移')} aria-label={t('上移')} disabled={busy || peer === 0} onClick={() => void alterRoute('move', item.id, { dir: 'up' })}><ArrowUp /></button>
                <button type="button" className="icon-btn" title={t('下移')} aria-label={t('下移')} disabled={busy || peer === panelPeers.length - 1} onClick={() => void alterRoute('move', item.id, { dir: 'down' })}><ArrowDown /></button>
            </div>}
          </section>;
        })}
        {has('match') && !sitePanel.name.startsWith('*') && <section className="site-panel-inheritance">
          {panelSources.length > 0 && <p>{t('继承来源')} <strong>{panelSources.join(', ')}</strong></p>}
          <HostInheritance actions={actions} host={sitePanel.name} scheme={sitePanel.scheme}
            clientID={clientFilter} revision={routeRevision} busy={busy} onLocate={locateRoute}
            onOverride={(scheme, location) => openEditor({ kind: 'create', host: sitePanel.name, scheme, location, clientID: clientFilter })}
            onExclude={(id, host, exclude) => void alterRoute('exclude', id, { host, exclude })} />
        </section>}
      </div>
    </Drawer>}
    {moreSite && !tool && !confirm && <Drawer title={t('更多操作')} subtitle={moreSite.name} onClose={closeSite}
      footer={<button type="button" className="btn" onClick={closeSite}>{t('关闭')}</button>}>
      <div className="site-panel">
        <div className="row-actions site-panel-rule-actions">
          {siteURL(siteKey({ host: moreSite.name }), moreSite.scheme, network) &&
            <a className="btn" href={siteURL(siteKey({ host: moreSite.name }), moreSite.scheme, network)} target="_blank" rel="noreferrer"><ExternalLink />{t('打开站点')}</a>}
          {has('match') && <button className="btn" onClick={() => openSiteRoutes({ host: moreSite.name, scheme: moreSite.scheme })}><Search />{t('路由命中测试')}</button>}
        </div>
        {moreRows.map(item => {
          const routeLink = siteURL(siteKey(item), item.scheme, network, item.location);
          if (!routeLink && !has('match') && !canManageRule(item)) return null;
          return <div key={item.id} id={`site-action-${item.id}`} className="site-panel-rule site-panel-rule-head">
            <strong className="mono">#{item.id} · {String(item.location || '').trim() || '/'}</strong>
            <div className="row-actions">
              {routeLink && <a className="icon-btn" title={t('打开路由')} aria-label={t('打开路由')} href={routeLink} target="_blank" rel="noreferrer"><ExternalLink /></a>}
              {has('match') && <button className="icon-btn" title={t('路由命中测试')} aria-label={t('路由命中测试')} onClick={() => openSiteRoutes(item, item.location || '/')}><Search /></button>}
              {mutable(item) && has('clear') && <button className="icon-btn" title={t('重置流量')} aria-label={t('重置流量')} onClick={() => ask(item, 'clear')}><RotateCcw /></button>}
              {mutable(item) && has('start') && has('stop') && <button className="icon-btn" title={t(isEnabled(item, spec.resource) ? '停止' : '启动')} aria-label={t(isEnabled(item, spec.resource) ? '停止' : '启动')} onClick={() => ask(item, isEnabled(item, spec.resource) ? 'stop' : 'start')}>{isEnabled(item, spec.resource) ? <Square /> : <Play />}</button>}
              {canChangeStatus(item) && <button className="icon-btn" title={t(isEnabled(item, spec.resource) ? '停用' : '启用')} aria-label={t(isEnabled(item, spec.resource) ? '停用' : '启用')} onClick={() => ask(item, 'status')}>{isEnabled(item, spec.resource) ? <Ban /> : <Play />}</button>}
              {mutable(item) && has('delete') && <button className="icon-btn" title={t('删除')} aria-label={t('删除')} onClick={() => ask(item, 'delete')}><Trash2 /></button>}
            </div>
          </div>;
        })}
      </div>
    </Drawer>}
    {details && <ResourceDetails discovery={discovery} spec={spec} initial={details} actions={actions}
      allowToggle={mutable(details)}
      allowClear={has('clear') && (mutable(details) || localClient(details))}
      allowEdit={has('update') && (mutable(details) || localClient(details))}
      notify={notify} onChanged={() => void load(false, true)} onClose={() => setDetails(null)}
      onEdit={() => openEditor({ kind: 'edit', id: details.id })}
      onLaunch={() => { setDetails(null); setTool({ kind: 'launch', id: details.id }); }} />}
    {(tool?.kind === 'create' || tool?.kind === 'edit') &&
      <ResourceEditor tool={tool} resource={spec.resource} discovery={discovery} actions={actions}
        notify={notify} onClose={() => setTool(null)} onSaved={async () => {
          if (spec.resource === 'hosts') {
            setRouteRevision(value => value + 1);
            await load(false, true);
          } else void load(false, true);
          setTool(null);
        }} />}
    {tool?.kind === 'routes' && <HostRoutes actions={actions} hostname={routeHost} scheme={tool.scheme} initialPath={tool.location}
      clientID={clientFilter} onChanged={() => { setRouteRevision(value => value + 1); void load(false, true); }} onClose={() => setTool(null)}
      onOverride={(host, scheme, location) => { setTool(null); openEditor({ kind: 'create', host, scheme, location, clientID: clientFilter }); }}
      onLocate={locateRoute} />}
    {tool?.kind === 'launch' && <LaunchEditor resource={spec.resource} discovery={discovery} actions={actions} id={tool.id!} notify={notify} onClose={() => setTool(null)} />}
    {qrClient && <ClientQRCodeDrawer item={qrClient} actions={actions} onClose={() => setQRClient(null)} notify={notify} />}
    {confirm && <ConfirmDialog title={confirm.title} message={batchProgress ? t('处理中') + ' ' + batchProgress : confirm.message} danger={confirm.danger} busy={busy} onCancel={() => setConfirm(null)} onConfirm={() => void runAction()} />}
  </div>;
}

function ResourceDetails({ discovery, spec, initial, actions, allowClear, allowEdit, allowToggle, notify, onChanged, onLaunch, onEdit, onClose }: {
  discovery: Discovery; spec: ResourceSpec; initial: AnyRecord; actions: Map<string, ActionEntry>; notify: Props['notify'];
  allowClear: boolean; allowEdit: boolean; allowToggle: boolean;
  onChanged: () => void; onLaunch: () => void; onEdit: () => void; onClose: () => void;
}) {
  const { t } = useI18n();
  const [item, setItem] = useState(initial);
  const [switches, setSwitches] = useState<AnyRecord>({});
  const [refresh, setRefresh] = useState(0);
  useEffect(() => {
    if (!actions.has(spec.resource + ':read') || spec.resource === 'tunnels' && (initial.generated || initial.read_only || initial.mode === 'service')) return;
    let current = true;
    void actionRequest(actions, spec.resource, 'read', { id: initial.id })
      .then(data => {
        if (!current || !data) return;
        setItem(adaptLegacyItem(spec.resource, { ...initial, ...normalizeLegacyKeys(data) as AnyRecord }));
        setSwitches({});
      })
      .catch(error => { if (current) notify((error as Error).message, 'error'); });
    return () => { current = false; };
  }, [actions, initial, notify, refresh, spec.resource]);
  const canLaunch = launchAvailable(discovery, spec.resource, item);
  const [pending, setPending] = useState(false);
  const [clear, setClear] = useState<{ mode: string; label: string }>();
  async function clearLimit() {
    if (!clear || pending) return;
    setPending(true);
    try {
      notify((await actionRequest(actions, spec.resource, 'clear', { id: item.id }, { mode: clear.mode })).msg);
      setRefresh(value => value + 1);
      onChanged();
    } catch (error) { notify((error as Error).message, 'error'); }
    finally { setPending(false); setClear(undefined); }
  }
  const toggleModes = item.mode === 'mixProxy' ?
    [['http', 'http_proxy', '启用 HTTP 代理'], ['socks5', 'socks5_proxy', '启用 SOCKS5']] : [];
  const clearModes: Array<[string, string]> = [['flow', '重置流量'], ['flow_limit', '清除流量上限'], ['time_limit', '清除到期限制']];
  if (spec.resource === 'clients') clearModes.push(['rate_limit', '清除速率上限'], ['conn_limit', '清除连接数限制'], ['tunnel_limit', '清除隧道数限制']);
  const canToggle = allowToggle && toggleModes.length > 0 && actions.has(spec.resource + ':start') && actions.has(spec.resource + ':stop');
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
    <ResourceMetrics item={item} spec={spec} />
    <ResourceConfiguration item={item} spec={spec} discovery={discovery} notify={notify} />
    <RouteWarnings entries={item.route_warnings} />
    {spec.resource === 'clients' && <ClientDiagnostics item={item} />}
    {canLaunch && <LaunchSummary discovery={discovery} resource={spec.resource} id={item.id} notify={notify} onEdit={onLaunch} />}
    {clear && <ConfirmDialog title={t(clear.label)} message={`${t(spec.title)} #${item.id}`} busy={pending}
      onCancel={() => setClear(undefined)} onConfirm={() => void clearLimit()} />}
    </div>
  </Drawer>;
}

function ResourceMetrics({ item, spec, includeIdentity = true }: { item: AnyRecord; spec: ResourceSpec; includeIdentity?: boolean }) {
  const { t } = useI18n();
  const columns = spec.columns.filter(column => column.kind !== 'pipe' &&
    (item.mode === 'secret' ? column.key !== 'service_total_bytes' : !['direct_flow', 'relay_flow'].includes(column.key)) &&
    (spec.resource !== 'clients' || !['id', 'remark'].includes(column.key)) &&
    (spec.resource !== 'clients' || !includeIdentity || !['addr', 'local_addr'].includes(column.key)));
  return <section className="detail-section"><h3>{t('运行状态')}</h3>
    <dl className="detail-grid">{columns.map(column => <DetailRow key={column.key}
      label={t(column.label)}
      value={renderCell(item, column.key, column.kind, t)} />)}</dl>
  </section>;
}

function ResourceConfiguration({ item, spec, discovery, notify }: {
  item: AnyRecord; spec: ResourceSpec; discovery: Discovery; notify: Props['notify'];
}) {
  const { t } = useI18n();
  const client = spec.resource === 'clients';
  const host = spec.resource === 'hosts';
  const managed = spec.resource === 'tunnels' && item.mode === 'clientlink';
  const cnf = client ? item.cnf : item.client?.cnf;
  const target = item.target_settings || {};
  const yesNo = (value: unknown) => t(value ? '是' : '否');
  const configured = (value: unknown) => t(value ? '已配置' : '未配置');
  const rows: Array<[string, unknown]> = managed ? [
    ['客户端 A（监听端）', item.client_id],
    ['客户端 A 的监听地址', item.port],
    ['客户端 B（目标端）', item.link_client_id],
    ['客户端 B 的回环端口', item.link_target_port],
    ['监听协议', item.link_protocol === 'all' ? 'TCP / UDP' : String(item.link_protocol || '').toUpperCase()],
    ['连接方式', t(({ auto: '自动', relay: '仅中转', direct: '仅直连' } as Record<string, string>)[item.link_mode] || '')],
  ] : [
    ['IP 白名单', item.white_ip_list], ['IP 黑名单', item.black_ip_list],
    ['名单优先级', t(item.ip_list_priority === 1 ? '白名单优先' : '黑名单优先')],
    ['仅允许已登记 IP', yesNo(item.registered_only)],
    ['加密', cnf && yesNo(cnf.crypt)],
    ['压缩', item.compress || (cnf?.compress ? cnf.compress_alg || 'snappy' : t('已停用'))],
    ['代理认证', configured(cnf?.u || cnf?.p || item.user_auth?.content || item.multi_account?.content)],
  ];
  if (client) rows.push(
    ['创建时间', item.create_time], ['最后在线', item.last_online_time], ['本地地址', item.local_addr],
    ['安装 ID', item.install_id], ['平台', item.platform], ['连接协议', item.mode],
    ['允许通过配置文件连接', yesNo(item.config_conn_allow)], ['Web 登录用户名', item.web_user_name],
    ['流量整形', discovery.features.shaping_enabled ? yesNo(cnf?.shaping) : undefined],
    ['验证密钥', !item.no_store && item.verify_key || undefined],
  );
  else if (!managed) rows.push(
    ['目标连接来源', t(target.local_proxy ? '由服务端连接' : '由客户端连接')],
    ['Proxy Protocol', target.proxy_protocol ?? 0],
    ['目标协议', host ? (item.target_is_https ? 'HTTPS' : 'HTTP') : item.target_type],
    ['服务类型', item.service_kind], ['虚拟服务状态', item.service_down ? t('虚拟服务离线') : undefined],
    ['中继策略', item.mode === 'secret' ? t(item.no_relay ? '仅允许直连' : '允许中继') : undefined],
    ['目标访问规则', item.dest_acl_mode ? t(item.dest_acl_mode === 1 ? '白名单' : '黑名单') : undefined],
    ['目标访问列表', item.dest_acl_mode ? item.dest_acl_rules : undefined],
  );
  if (host) {
    rows.push(
      ['路由类型', item.location_kind], ['路径改写', item.path_template], ['优先级', item.priority],
      ['请求头改写', publicHeaders(item.header_change)], ['响应头改写', publicHeaders(item.resp_header_change)],
      ['Host 改写', item.host_change], ['重定向地址', item.redirect_url],
      ['自动 CORS', yesNo(item.auto_cors)], ['兼容模式', yesNo(item.compat_mode)],
      ['继承到子域名', yesNo(item.subtree)], ['排除继承', item.subtree_exclude],
    );
    if (item.scheme !== 'http') rows.push(
      ['HTTPS 模式', t(item.https_just_proxy ? 'TLS 透传' : item.tls_offload ? 'TLS 卸载' : 'HTTPS 反向代理')],
      ['HTTPS 重定向', yesNo(item.auto_https)],
      ['证书来源', !item.https_just_proxy ? t(item.auto_ssl ? '自动申请证书' :
        item.cert_file || item.key_file ? '自定义证书' : '默认服务器证书') : undefined],
    );
  }
  const copyLabels: Record<string, string> = {
    'ID': '复制 ID', '备注': '复制备注', '地址': '复制地址', '本地地址': '复制本地地址',
    '安装 ID': '复制安装 ID', '验证密钥': '复制验证密钥',
  };
  if (client) rows.unshift(['ID', item.id], ['备注', item.remark], ['地址', item.addr]);
  return <section className="detail-section"><h3>{t('配置详情')}</h3><dl className="detail-grid">
    {rows.filter(([, value]) => value != null && value !== '').map(([label, value]) => {
      const text = Array.isArray(value) ? value.join(', ') || '—' : String(value);
      return <DetailRow key={label} label={t(label)} value={<span className="detail-value">{text}
        {copyLabels[label] && <CopyButton label={copyLabels[label]} value={text} notify={notify} />}
      </span>} />;
    })}
  </dl></section>;
}

function publicHeaders(value?: string) {
  return value?.replace(/^(\s*(?:Authorization|Proxy-Authorization|Cookie|Set-Cookie)\s*[:=]).*$/gim, '$1 •••');
}

function ClientDiagnostics({ item }: { item: AnyRecord }) {
  const { t } = useI18n();
  const link = item.link;
  const history: AnyRecord[] = Array.isArray(item.connection_history) ? item.connection_history : [];
  const columns = [
    { key: 'carrier', label: '传输协议' }, { key: 'rtt_ms', label: '延迟' }, { key: 'up_sec', label: '运行时长' },
    { key: 'sent', label: '发送' }, { key: 'received', label: '接收' }, { key: 'rate', label: '交付速率' }, ...pipeColumns,
  ];
  if (!link && !history.length && !item.shaped) return null;
  return <section className="detail-section"><h3>{t('连接详情')}</h3>
    {link && <dl className="detail-grid">
      <DetailRow label={t('管道')} value={link.pipes || '—'} />
      <DetailRow label={t('上行调度')} value={item.cnf?.scheduler_up || '—'} />
      <DetailRow label={t('下行调度')} value={item.cnf?.scheduler_down || '—'} />
      {item.cnf?.crypt && <DetailRow label={t('加密记录模式')} value={link.records?.join(' · ') || '—'} />}
      <DetailRow label={t('整形注入回绝')} value={link.inject_rejects ?? 0} />
      <DetailRow label={t('数据报丢弃')} value={link.datagram_drops || '0'} />
    </dl>}
    {link?.pipe_list?.length > 0 && <div className="table-wrap" tabIndex={0} role="region" aria-label={t('管道')}>
      <table><thead><tr>{columns.map(column => <th key={column.key}>{t(column.label)}</th>)}</tr></thead>
        <tbody>{link.pipe_list.map((pipe: AnyRecord, index: number) => <tr key={index}>
          {columns.map(column => <td key={column.key} className="mono">{pipeValue(pipe, column.key, t)}</td>)}
        </tr>)}</tbody></table>
    </div>}
    {history.length > 0 && <details className="editor-group"><summary>{t('连接历史')}</summary>
      <div className="table-wrap resource-table"><table><thead><tr><th>{t('上线时间')}</th><th>{t('离线时间')}</th></tr></thead>
        <tbody>{[...history].reverse().map((entry, index) => <tr key={index}><td>{formatDateTime(entry.online_time)}</td><td>{formatDateTime(entry.offline_time)}</td></tr>)}</tbody>
      </table></div></details>}
    {item.shaped && <details className="editor-group"><summary>{t('流量整形')}</summary>
      <dl className="detail-grid">
        <DetailRow label={t('整形额外流量')} value={formatBytes(item.shaped.wire || 0)} />
        <DetailRow label={t('整形等待')} value={`${item.shaped.stall_ms || 0} ms`} />
        <DetailRow label={t('整形注入')} value={item.shaped.injected || 0} />
        <DetailRow label={t('整形错误')} value={item.shaped.faults || 0} />
      </dl></details>}
  </section>;
}

function pipeValue(pipe: AnyRecord, key: string, t: (source: string) => string) {
  const value = pipe[key];
  switch (key) {
    case 'carrier': return pipe.standby ? `${value} · ${t('备用路径')}` : value;
    case 'health': return value ? `${t(value)}${pipe.health_reason ? ` (${pipe.health_reason})` : ''}` : '—';
    case 'loss_pct': return value >= 0 ? `${value} %` : '—';
    case 'q_delay_ms':
    case 'rtt_ms': return value > 0 ? `${value} ms` : '—';
    case 'peer_rx': return value >= 0 ? `${formatBytes(value)}/s` : '—';
    case 'rate': return value > 0 ? `${formatBytes(value)}/s` : '—';
    case 'held': return value ? t(value) : '—';
    case 'up_sec':
    case 'idle_sec': return formatDuration(value || 0);
    default: return formatBytes(value || 0);
  }
}

function formatDuration(seconds: number) {
  const units = [[86400, 'd'], [3600, 'h'], [60, 'm'], [1, 's']] as const;
  return units.reduce<string[]>((parts, [duration, unit]) => {
    const count = Math.floor(seconds / duration);
    seconds %= duration;
    if (count) parts.push(count + unit);
    return parts;
  }, []).slice(0, 2).join(' ') || '0s';
}

function launchAvailable(discovery: Discovery, resource: string, item: AnyRecord) {
  if (item.id <= 0 || item.no_store || resource === 'hosts' || resource === 'tunnels' && item.mode !== 'secret') return false;
  return discovery.pages.some(page => page.controller === (resource === 'clients' ? 'client' : 'index') && page.action === 'launch');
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
  return Boolean(item.status ?? (resource === 'clients' && item.is_connect));
}

function renderCell(item: AnyRecord, key: string, kind = '', t: (value: string) => string) {
  const value = item[key];
  if (kind === 'title') return <div><div className="cell-title">{value || t('未命名')}</div>{item.id && key !== 'username' && <div className="cell-sub">#{item.id}</div>}</div>;
  if (kind === 'online' || kind === 'inverseOnline' || kind === 'connection') {
    const enabled = kind === 'inverseOnline' ? !value : !!value;
    const label = key === 'run_status' ? (enabled ? '监听中' : '未监听') : key === 'is_connect' || kind === 'connection' ? (enabled ? '在线' : '离线') : (enabled ? '已启用' : '已停用');
    return <span className={`badge ${enabled ? 'ok' : 'off'}`}>{t(label)}</span>;
  }
  if (kind === 'bytes') {
    if (key === 'relay_flow' && !['secret', 'clientlink'].includes(item.mode)) return '—';
    return <span className="mono">{formatBytes(Number(value || 0), key.endsWith('_bps'))}{key.includes('rate') && '/s'}</span>;
  }
  if (kind === 'quota') return value == null ? t('无限制') : formatBytes(value);
  if (kind === 'quotaNumber') return value > 0 ? value : t('无限制');
  if (kind === 'rateLimit') return value > 0 ? formatBytes(value * 1024) + '/s' : t('无限制');
  if (kind === 'duration') return value == null ? t('无限制') : value <= 0 ? t('已到期') : formatDuration(value);
  if (kind === 'direct') return ['secret', 'clientlink'].includes(item.mode) ? `${formatBytes(item.direct_in)} / ${formatBytes(item.direct_out)}` : '—';
  if (kind === 'pipe') return item.link?.pipe_list?.length
    ? item.link.pipe_list.map((pipe: AnyRecord, index: number) => <div key={index}>{pipeValue(pipe, key, t)}</div>) : '—';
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

function tunnelAddress(item: AnyRecord, serverIP = '', port = item.port) {
  const ip = item.server_ip && !['0.0.0.0', '::'].includes(item.server_ip) ? String(item.server_ip) : serverIP;
  const host = ip.includes(':') && !ip.startsWith('[') ? `[${ip}]` : ip;
  return host ? `${host}:${port}` : port;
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
  result.client_connected = result.client?.is_connect;
  if (result.target && typeof result.target === 'object') {
    result.target_settings = result.target;
    result.target = result.target.target_str || '';
  }
  const flow = result.flow || {};
  result.inlet_flow = Number(flow.inlet_flow || 0);
  result.export_flow = Number(flow.export_flow || 0);
  result.direct_in = Number(flow.direct_in || 0);
  result.direct_out = Number(flow.direct_out || 0);
  result.direct_flow = result.direct_in + result.direct_out;
  result.total_bytes = result.inlet_flow + result.export_flow;
  result.service_total_bytes = result.total_bytes;
  result.relay_flow = ['secret', 'clientlink'].includes(result.mode) ? result.total_bytes : undefined;
  result.actual_flow = result.total_bytes * 2;
  result.flow_limit = flow.flow_limit > 0 ? flow.flow_limit * 1024 * 1024 : null;
  result.flow_remain = result.flow_limit === null ? null : result.flow_remain ?? result.flow_limit - result.total_bytes;
  result.expire_at = flow.time_limit;
  const expiry = parseTimeValue(result.expire_at);
  result.time_remain = expiry ? Math.ceil((expiry.getTime() - Date.now()) / 1000) : null;
  result.now_rate_total_bps = 8 * (Number(result.upload_rate || 0) + Number(result.download_rate || 0));
  result.total_now_rate_total_bps = result.now_rate_total_bps;
  if (resource === 'tunnels') {
    result.listener_port = result.port;
    if (result.ports) result.port = result.ports;
    if (result.mode === 'clientlink') {
      result.port = tunnelAddress(result, result.server_ip);
      result.target = `${result.link_client_id} · 127.0.0.1:${result.link_target_port}`;
    }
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
  if (window.location.hash !== next) window.history.replaceState(history.state, '', next);
}

function navigateResource(page: 'tunnels' | 'hosts', params: Record<string, string | number>) {
  const query = new URLSearchParams(Object.entries(params).map(([key, value]) => [key, String(value)]));
  window.location.hash = `/${page}?${query}`;
}

function sortFieldForResource(resource: string, column: ResourceColumn) {
  const common: Record<string, string> = {
    id: 'Id', remark: 'Remark', client_id: 'Client.Id', target: 'Target.TargetStr', port: 'Port', mode: 'Mode',
    status: 'Status', is_connect: 'IsConnect', total_bytes: 'TotalFlow', service_total_bytes: 'TotalFlow',
    total_now_rate_total_bps: 'Speed', now_rate_total_bps: 'Speed', run_status: 'RunStatus',
    addr: 'Addr', host: 'Host', is_close: 'IsClose', scheme: 'Scheme', location: 'Location',
  };
  if (resource === 'tunnels' && ['run_status', 'client_connected'].includes(column.key)) return 'local:' + column.key;
  return column.sort || common[column.key] || 'local:' + column.key;
}

function sortRows(rows: AnyRecord[], column: ResourceColumn, order: string) {
  function value(row: AnyRecord) {
    if (column.kind === 'pipe') return row.link?.pipe_list?.[0]?.[column.key];
    if (column.kind === 'time') return parseTimeValue(row[column.key])?.getTime();
    return row[column.key];
  }
  rows.sort((a, b) => {
    const left = value(a);
    const right = value(b);
    if (left == null || right == null) return Number(left == null) - Number(right == null);
    const comparison = typeof left === 'number' || typeof left === 'boolean'
      ? Number(left) - Number(right)
      : String(left).localeCompare(String(right), undefined, { numeric: true });
    return order === 'desc' ? -comparison : comparison;
  });
}

function readPage(query: URLSearchParams) {
  const page = Number(query.get('page'));
  return Number.isSafeInteger(page) && page > 0 ? page : 1;
}

function tunnelTestLinks(item: AnyRecord, server = '') {
  const port = Number(item.listener_port);
  if (item.mode !== 'tcp' || !item.run_status || !Number.isInteger(port) || port <= 0 || port > 65535) return [];
  try {
    const address = tunnelAddress(item, server || location.hostname, port);
    const http = new URL('http://' + address);
    if (http.pathname !== '/' || http.username || http.password || http.search || http.hash) return [];
    const https = new URL('https://' + address);
    if (item.observed_web_transport === 'http') return [{ href: http.href, label: '打开 TCP 入口' }];
    if (item.observed_web_transport === 'tls') return [{ href: https.href, label: '打开 TCP 入口' }];
    return [{ href: http.href, label: '打开 HTTP 入口' }, { href: https.href, label: '打开 HTTPS 入口' }];
  } catch { return []; }
}
