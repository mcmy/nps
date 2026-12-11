import { AlertTriangle, Radio, Server, Wifi } from 'lucide-react';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { actionRequest, pageData } from '../lib/api';
import { useI18n } from '../lib/i18n';
import type { ActionEntry, AnyRecord, Discovery } from '../lib/types';
import { ConfirmDialog } from './Overlay';
import RefreshControls from './RefreshControls';
import { formatBytes } from './ResourcePage';

const POLL_INTERVAL_MS = 3000;

export default function Dashboard({ discovery, notify, actions }: { actions: Map<string, ActionEntry>; discovery: Discovery; notify: (message: string, type?: 'success' | 'error') => void }) {
  const { language, t } = useI18n();
  const [data, setData] = useState<AnyRecord | null>(null);
  const [live, setLive] = useState(true);
  const [operating, setOperating] = useState(false);
  const [confirm, setConfirm] = useState<{ action: string; label: string }>();
  const [restartVersion, setRestartVersion] = useState<string | null>(null);
  const [runtime, setRuntime] = useState<AnyRecord>({});
  const [loading, setLoading] = useState(true);
  const [pollError, setPollError] = useState('');
  const [updatedAt, setUpdatedAt] = useState(0);
  const inFlight = useRef(false);
  const firstLoad = useRef(true);

  const load = useCallback(async (silent = false) => {
    if (inFlight.current) return;
    inFlight.current = true;
    if (!silent) setLoading(true);
    try {
      const page = await pageData(discovery, 'index/index');
      const runtime = page.data || {};
      const display = runtime.display || {};
      setData({
        registration: { runtime_started_at: runtime.upSecs ? Date.now() / 1000 - runtime.upSecs : 0, version: runtime.version,
          counts: { clients: runtime.clientCount, online_clients: runtime.clientOnlineCount, tunnels: Number(runtime.tcpC || 0) + Number(runtime.udpCount || 0) + Number(runtime.secretCount || 0) + Number(runtime.socks5Count || 0) + Number(runtime.httpProxyCount || 0), hosts: runtime.hostCount } },
        usage_snapshot: { summary: { total_in_bytes: runtime.inletFlowCount, total_out_bytes: runtime.exportFlowCount } },
        display: { ...display, http_proxy_port: display.http_proxy_port || runtime.httpProxyPort, https_proxy_port: display.https_proxy_port || runtime.httpsProxyPort,
          links: page.link_urls, primary: page.bridge_url, ip: page.ip, ports: page, websocketPath: page.ws_path || '/ws' },
      });
      setRuntime({ ...runtime, allow_server_update: page.allow_server_update, server_update_available: page.server_update_available });
      setUpdatedAt(Date.now());
      setPollError('');
    } catch (error) {
      const message = (error as Error).message;
      setPollError(message);
      if (firstLoad.current || !silent) notify(message, 'error');
    } finally {
      firstLoad.current = false;
      inFlight.current = false;
      setLoading(false);
    }
  }, [discovery, notify]);

  useEffect(() => {
    if (restartVersion !== null) return;
    if (firstLoad.current || live) void load(!firstLoad.current);
    if (!live || !discovery.session.is_admin) return;
    const timer = window.setInterval(() => void load(true), POLL_INTERVAL_MS);
    return () => window.clearInterval(timer);
  }, [load, live, discovery.session.is_admin, restartVersion]);

  useEffect(() => {
    if (restartVersion === null || !discovery.routes.overview) return;
    const deadline = Date.now() + 120_000;
    let active = true;
    let timer = 0;
    let controller: AbortController | undefined;
    async function poll() {
      controller = new AbortController();
      const timeout = window.setTimeout(() => controller?.abort(), 3000);
      try {
        const response = await fetch(discovery.routes.overview, {
          headers: { Accept: 'application/json' }, cache: 'no-store', signal: controller.signal,
        });
        if (active && response.status === 401) { location.reload(); return; }
        if (response.ok) {
          const result = await response.json();
          if (active && result.data?.version && result.data.version !== restartVersion) { location.reload(); return; }
        }
      } catch {
        // Connection failures are expected while the new server starts.
      } finally { window.clearTimeout(timeout); }
      if (!active) return;
      if (Date.now() >= deadline) {
        notify(t('等待新版本超时，请刷新后检查当前版本'), 'error');
        setRestartVersion(null);
      } else timer = window.setTimeout(() => void poll(), 2000);
    }
    timer = window.setTimeout(() => void poll(), 3000);
    return () => { active = false; window.clearTimeout(timer); controller?.abort(); };
  }, [discovery.routes.overview, notify, restartVersion, t]);
  const view = useMemo(() => {
    const registration = data?.registration || data || {};
    const usage = data?.usage_snapshot || {};
    const counts = registration.counts || usage.summary || {};
    const display = data?.display || registration.display || {};
    const health = registration.health || {};
    const summary = usage.summary || {};
    return { registration, counts, display, health, summary };
  }, [data]);
  const history = useMemo(() => Object.entries(runtime)
    .filter(([key, value]) => /^sys\d+$/.test(key) && value && typeof value === 'object')
    .sort(([left], [right]) => Number(left.slice(3)) - Number(right.slice(3)))
    .map(([, value]) => value as AnyRecord), [runtime]);
  const totalTraffic = Number(view.summary.total_in_bytes || 0) + Number(view.summary.total_out_bytes || 0);
  const uptime = view.registration.runtime_started_at ? Math.max(0, Date.now() / 1000 - view.registration.runtime_started_at) : 0;
  const loadAverage = parseLoad(runtime.load);
  const modes = [
    ['TCP', runtime.tcpC], ['UDP', runtime.udpCount], ['Secret', runtime.secretCount],
    ['Socks5', runtime.socks5Count], ['P2P', runtime.p2pCount], ['HTTP', runtime.httpProxyCount],
    [t('客户端互联'), runtime.clientLinkCount],
  ].filter(([, value]) => Number(value || 0) > 0) as Array<[string, number]>;
  const modeTotal = modes.reduce((total, [, value]) => total + Number(value || 0), 0);

  async function operate() {
    if (!confirm || operating || restartVersion !== null) return;
    const { action } = confirm;
    setOperating(true);
    try {
      const result = await actionRequest(actions, 'system', action);
      notify(result.msg || t('操作完成'));
      if (action === 'update' && result.msg === 'server updated, restarting') {
        setRestartVersion(String(runtime.version || discovery.app.version));
      } else await load();
    } catch (error) { notify((error as Error).message, 'error'); }
    finally { setOperating(false); setConfirm(undefined); }
  }

  return <div className="page-enter"><header className="page-header"><div><h1>{t('运行概览')}</h1><p>{t('节点状态、资源规模与入口流量')}</p></div><div className="page-actions">
      {actions.has('system:reload_shaping') && runtime.shaping && <button className="btn" disabled={operating || restartVersion !== null} onClick={() => setConfirm({ action: 'reload_shaping', label: '重载流量整形' })}>{t('重载流量整形')}</button>}
      {actions.has('system:update') && (runtime.allow_server_update || runtime.server_update_available) && <button className="btn" disabled={operating || restartVersion !== null}
        onClick={() => setConfirm({ action: 'update', label: runtime.server_update_available ? '更新服务端' : '检查更新' })}>{t(restartVersion !== null ? '等待服务重启' : runtime.server_update_available ? '更新服务端' : '检查更新')}</button>}
      <span className={`poll-state ${pollError ? 'error' : live && discovery.session.is_admin ? 'ok' : ''}`} title={t(pollError || (!discovery.session.is_admin ? '上次更新' : live ? '实时更新正常' : '自动刷新已暂停'))}>{pollError ? <AlertTriangle size={14} /> : null}{updatedAt ? new Date(updatedAt).toLocaleTimeString(language === 'en' ? 'en' : undefined) : t('连接中')}</span>
      <RefreshControls auto={discovery.session.is_admin ? { running: live, toggle: () => setLive(value => !value) } : undefined}
        loading={loading} onRefresh={() => void load()} />
    </div></header>
    {confirm && <ConfirmDialog title={t(confirm.label)} message={t('确认执行此服务端操作？')} danger={false}
      busy={operating} onCancel={() => setConfirm(undefined)} onConfirm={() => void operate()} />}
    {discovery.session.is_admin && <div className="metric-grid">
      <Metric label={t('客户端')} value={loading && !data ? '—' : view.counts.clients ?? 0} note={`${view.counts.online_clients ?? 0} ${t('在线')}`} progress={percent(view.counts.online_clients, view.counts.clients)} />
      <Metric label={t('TCP 连接数')} value={runtime.tcpCount ?? '—'} note={t('当前连接')} color="var(--blue)" />
      <Metric label={t('隧道与域名代理')} value={loading && !data ? '—' : `${view.counts.tunnels ?? 0} / ${view.counts.hosts ?? 0}`} note={t('隧道 / 域名代理')} color="var(--warning)" />
      <Metric label={t('累计流量')} value={loading && !data ? '—' : formatBytes(totalTraffic)} note={`${t('接收')} ${formatBytes(view.summary.total_in_bytes || 0)} · ${t('发送')} ${formatBytes(view.summary.total_out_bytes || 0)}`} />
    </div>}
    <div className="panel-grid">
      <section className="panel"><header className="panel-head"><Server size={16} />&nbsp;&nbsp;{t('节点信息')}</header><dl className="details-list">
        <Detail label={t('版本')} value={view.registration.version || discovery.app.version} />
        <Detail label={t('最低客户端版本')} value={runtime.minVersion || '-'} />
        <Detail label={t('登记 IP 数')} value={runtime.registeredIps ?? '-'} />
        {discovery.session.is_admin && <>
          <Detail label={t('运行时间')} value={formatDuration(uptime, language, t)} />
          <Detail label={t('日志等级')} value={runtime.logLevel || '-'} />
          <Detail label={t('流量保存间隔')} value={runtime.flowStoreInterval ?? '-'} />
          <Detail label={t('P2P 地址')} value={runtime.p2pAddr || '-'} mono />
          <Detail label={t('服务端公开地址')} value={runtime.publicServerAddresses || '-'} mono />
        </>}
      </dl></section>
      <section className="panel"><header className="panel-head"><Wifi size={16} />&nbsp;&nbsp;{t('接入端点')}</header><dl className="details-list">
        <Detail label={t('服务端地址')} value={view.display.ip || '-'} mono />
        {Object.entries(view.display.links || {}).map(([protocol, link]) => <Detail key={protocol} label={protocol.toUpperCase()} value={link} mono />)}
        <Detail label={t('主桥接地址')} value={view.display.primary || '-'} mono />
        <Detail label="TCP / TLS" value={`${view.display.ports?.tcp_p || '0'} / ${view.display.ports?.tls_p || '0'}`} mono />
        <Detail label="KCP" value={view.display.ports?.kcp_p || '0'} mono />
        <Detail label="WS / WSS" value={`${view.display.ports?.ws_p || '0'} / ${view.display.ports?.wss_p || '0'}`} mono />
        <Detail label={t('WebSocket 路径')} value={view.display.websocketPath} mono />
        {discovery.session.is_admin && <Detail label="HTTP / HTTPS" value={`${view.display.http_proxy_port || '-'} / ${view.display.https_proxy_port || '-'}`} mono />}
      </dl></section>
    </div>
    {discovery.session.is_admin && runtime.shaping && <details className="panel editor-group"><summary>{t('流量整形')}</summary><pre className="console-output">{JSON.stringify(runtime.shaping, null, 2)}</pre></details>}
    {discovery.session.is_admin && discovery.features.system_info_display && Object.keys(runtime).length > 0 && <section className="panel section-gap"><header className="panel-head"><Server size={16} />&nbsp;&nbsp;{t('系统运行指标')}</header>
      <div className="runtime-grid">
        <RuntimeMetric label="CPU" value={`${runtime.cpu ?? 0}%`} progress={Number(runtime.cpu || 0)} />
        <RuntimeMetric label={t('内存')} value={`${runtime.virtual_mem ?? 0}%`} note={`${t('交换内存')} ${runtime.swap_mem ?? 0}%`} progress={Number(runtime.virtual_mem || 0)} />
        <RuntimeMetric label={t('连接数')} value={runtime.tcp ?? 0} note={`TCP · ${runtime.udp ?? 0} UDP`} />
        <RuntimeMetric label={t('网络吞吐')} value={`${formatBytes(Number(runtime.io_recv || 0))}/s`} note={`${t('发送')} ${formatBytes(Number(runtime.io_send || 0))}/s`} />
      </div>
      <dl className="runtime-summary"><Detail label={t('系统负载')} value={`${formatNumber(loadAverage.load1)} / ${formatNumber(loadAverage.load5)} / ${formatNumber(loadAverage.load15)}`} mono /></dl>
      {history.length > 0 && <TrendPanel history={history} t={t} />}
      {modes.length > 0 && <section className="distribution"><h3>{t('隧道模式分布')}</h3>{modes.map(([label, value]) => <div className="distribution-row" key={label}><span>{label}</span><div className="distribution-track"><i style={{ width: `${Math.max(3, Number(value) / modeTotal * 100)}%` }} /></div><strong>{value}</strong></div>)}</section>}
    </section>}
  </div>;
}

function TrendPanel({ history, t }: { history: AnyRecord[]; t: (source: string) => string }) {
  const [selected, setSelected] = useState<number>();
  const series = [
    ['CPU', 'cpu', '%'], [t('内存'), 'virtual_mem', '%'], [t('交换内存'), 'swap_mem', '%'],
    [t('接收'), 'io_recv', '/s'], [t('发送'), 'io_send', '/s'], ['TCP', 'tcp', ''], ['UDP', 'udp', ''],
    ['Load 1m', 'load1', ''], ['Load 5m', 'load5', ''], ['Load 15m', 'load15', ''],
  ];
  const samples = history.slice(-24);
  const active = selected == null ? samples.length - 1 : Math.min(selected, samples.length - 1);
  return <section className="trend-panel"><div className="trend-header"><h3>{t('历史趋势')}</h3>
    <div className="trend-samples">
      <label>{t('采样时间')} <input type="range" aria-valuetext={samples[active]?.time} min={0} max={samples.length - 1} value={active}
        onChange={event => setSelected(Number(event.target.value))} /></label>
      <output>{samples[active]?.time || `${active + 1} / ${samples.length}`}</output>
      <button type="button" className="icon-btn" title={t('最新采样')} aria-label={t('最新采样')} aria-pressed={selected == null} onClick={() => setSelected(undefined)}><Radio /></button>
    </div></div>
    <div className="trend-grid">{series.map(([label, key, suffix]) => {
      const values = samples.map(sample => Number(sample[key] ?? parseLoad(sample.load)[key] ?? 0));
      const max = Math.max(...values, 1);
      const format = (value: number) => key.startsWith('io_') ? formatBytes(value) + suffix : value.toLocaleString(undefined, { maximumFractionDigits: 2 }) + suffix;
      return <div className="trend" key={key}>
        <header><span>{label}</span><strong>{format(values[active])}</strong></header>
        <div className="trend-bars">{values.map((value, index) =>
          <button key={index} type="button" className={index === active ? 'active' : ''}
            title={`${samples[index].time || index + 1} · ${label} · ${format(value)}`}
            aria-pressed={index === active} onMouseEnter={() => setSelected(index)} onClick={() => setSelected(index)}
            style={{ height: `${Math.max(4, value / max * 100)}%` }} />)}
        </div>
      </div>;
    })}</div>
  </section>;
}

function Metric({ label, value, note, progress = 0, color }: { label: string; value: any; note: string; progress?: number; color?: string }) { return <div className="metric" style={{ '--metric-progress': `${Math.max(0, Math.min(100, progress))}%`, '--metric-color': color } as React.CSSProperties}><div className="metric-label">{label}</div><div className="metric-value">{value}</div><div className="metric-note">{note}</div></div>; }
function Detail({ label, value, mono }: { label: string; value: any; mono?: boolean }) { return <div className="details-row"><dt>{label}</dt><dd className={mono ? 'mono' : ''}>{String(value ?? '-')}</dd></div>; }
function RuntimeMetric({ label, value, note, progress }: { label: string; value: any; note?: string; progress?: number }) { return <div className="runtime-metric"><span>{label}</span><strong>{String(value)}</strong>{note && <small>{note}</small>}{progress !== undefined && <div className="runtime-meter"><i style={{ width: `${Math.max(0, Math.min(100, progress))}%` }} /></div>}</div>; }
function percent(part: number, total: number) { return total ? Number(part || 0) / total * 100 : 4; }
function parseLoad(value: unknown) { if (value && typeof value === 'object') return value as AnyRecord; try { return JSON.parse(String(value || '{}')); } catch { return {}; } }
function formatNumber(value: unknown) { const number = Number(value); return Number.isFinite(number) ? number.toFixed(2) : '-'; }
function formatDuration(seconds: number, language: 'zh' | 'en', t: (source: string) => string) { const days = Math.floor(seconds / 86400); const hours = Math.floor(seconds % 86400 / 3600); const minutes = Math.floor(seconds % 3600 / 60); return language === 'en' ? `${days ? `${days}${t('天')} ` : ''}${hours}${t('小时')} ${minutes}${t('分')}` : `${days ? `${days}天 ` : ''}${hours}小时 ${minutes}分`; }
