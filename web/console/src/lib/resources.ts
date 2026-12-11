export interface ResourceColumn {
  key: string;
  label: string;
  kind?: string;
  optional?: boolean;
  sort?: string;
}

export interface ResourceSpec {
  resource: 'clients' | 'tunnels' | 'hosts';
  title: string;
  description: string;
  columns: ResourceColumn[];
}

export const creatableTunnelModes = [
  { value: 'tcp', label: 'TCP 端口转发' },
  { value: 'udp', label: 'UDP 端口转发' },
  { value: 'mixProxy', label: '混合代理（HTTP / Socks5）' },
  { value: 'secret', label: 'Secret 隧道' },
  { value: 'clientlink', label: '客户端互联' },
  { value: 'httpProxy', label: 'HTTP 代理' },
  { value: 'socks5', label: 'Socks5' },
  { value: 'tcpTrans', label: '透明 TCP 代理' },
];

export const tunnelModeOptions = [
  ...creatableTunnelModes,
  { value: 'service', label: '虚拟服务' },
];

export function proxyMode(mode: string, http: boolean, socks5: boolean) {
  if (mode === 'mixProxy' && http !== socks5) return http ? 'httpProxy' : 'socks5';
  return mode;
}

export const tunnelModeDetails: Record<string, string> = {
  tcp: '转发 TCP 服务端口到客户端目标',
  udp: '转发 UDP 服务端口到客户端目标',
  mixProxy: '提供 HTTP 与 Socks5 代理入口',
  secret: '使用识别密钥建立直连或经服务端中继',
  clientlink: '在客户端 A 监听，转发到客户端 B 的 127.0.0.1 端口。',
  httpProxy: '仅提供 HTTP 代理入口',
  socks5: '仅提供 SOCKS5 代理入口，支持 TCP 和 UDP',
  tcpTrans: '转发由系统重定向的 TCP 连接，需要受支持的系统和防火墙规则',
};

const quotas: ResourceColumn[] = [
  { key: 'download_rate', label: '下载速率', kind: 'bytes', sort: 'DownloadRate' },
  { key: 'upload_rate', label: '上传速率', kind: 'bytes', sort: 'UploadRate' },
  { key: 'inlet_flow', label: '接收流量', kind: 'bytes', sort: 'InletFlow' },
  { key: 'export_flow', label: '发送流量', kind: 'bytes', sort: 'ExportFlow' },
  { key: 'actual_flow', label: '服务端实际流量', kind: 'bytes', sort: 'ActualFlow' },
  { key: 'flow_remain', label: '剩余流量', kind: 'quota', sort: 'FlowRemain' },
  { key: 'flow_limit', label: '流量上限', kind: 'quota', sort: 'Flow.FlowLimit' },
  { key: 'time_remain', label: '剩余时间', kind: 'duration', sort: 'TimeRemain' },
  { key: 'max_conn', label: '最大连接数', kind: 'quotaNumber' },
];

export const pipeColumns = [
  { key: 'health', label: '管道健康' }, { key: 'loss_pct', label: '丢包率' },
  { key: 'q_delay_ms', label: '队列延迟' }, { key: 'peer_rx', label: '对端接收速率' },
  { key: 'held', label: '保持方' }, { key: 'idle_sec', label: '空闲时间' },
];

const optional = (...columns: ResourceColumn[]) => columns.map(column => ({ ...column, optional: true }));
const connected = { key: 'client_connected', label: '客户端连接', kind: 'connection', sort: 'Client.IsConnect' };
const expiry = { key: 'expire_at', label: '到期', kind: 'time', sort: 'Flow.TimeLimit' };
const connections = { key: 'now_conn', label: '连接数', kind: 'number', sort: 'NowConn' };
const directionalLimits: ResourceColumn[] = [
  { key: 'upload_limit', label: '上传速率上限', kind: 'rateLimit' },
  { key: 'download_limit', label: '下载速率上限', kind: 'rateLimit' },
];

export const resourceSpecs: Record<ResourceSpec['resource'], ResourceSpec> = {
  clients: {
    resource: 'clients', title: '客户端', description: '管理接入节点、认证和资源配额',
    columns: [
      { key: 'id', label: 'ID', kind: 'id' }, { key: 'remark', label: '备注', kind: 'title' },
      { key: 'status', label: '启用状态', kind: 'online' },
      { key: 'is_connect', label: '连接', kind: 'online' }, { key: 'addr', label: '地址', kind: 'mono' },
      { ...connections }, { key: 'total_now_rate_total_bps', label: '实时速率', kind: 'bytes' },
      { key: 'total_bytes', label: '累计流量', kind: 'bytes' }, expiry,
      ...optional(...quotas,
        { key: 'rate_limit', label: '速率上限', kind: 'rateLimit' },
        { key: 'max_tunnel_num', label: '最大隧道数', kind: 'quotaNumber' },
        { key: 'version', label: '版本', sort: 'Version' },
        { key: 'local_addr', label: '本地地址', kind: 'mono', sort: 'LocalAddr' },
        ...pipeColumns.map(column => ({ ...column, kind: 'pipe' }))),
    ],
  },
  tunnels: {
    resource: 'tunnels', title: '隧道', description: '管理 TCP、UDP、混合代理与 P2P 服务',
    columns: [
      { key: 'id', label: 'ID', kind: 'id' }, { key: 'remark', label: '备注', kind: 'title' },
      { key: 'mode', label: '模式', kind: 'mode' }, { key: 'client_id', label: '客户端', kind: 'client' },
      { key: 'port', label: '服务端口', kind: 'number' }, { key: 'target', label: '目标', kind: 'mono' },
      { key: 'status', label: '启用状态', kind: 'online' },
      { key: 'run_status', label: '监听状态', kind: 'online' }, connected, { key: 'now_rate_total_bps', label: '实时速率', kind: 'bytes' },
      { key: 'service_total_bytes', label: '累计流量', kind: 'bytes' },
      ...optional(expiry, connections, ...quotas, ...directionalLimits,
        { key: 'direct_flow', label: '直连流量（接收 / 发送）', kind: 'direct' },
        { key: 'relay_flow', label: '中继流量', kind: 'bytes' }),
    ],
  },
  hosts: {
    resource: 'hosts', title: '域名代理', description: '管理 HTTP/HTTPS 域名、证书和请求改写',
    columns: [
      { key: 'id', label: '规则', kind: 'id' },
      { key: 'target', label: '目标', kind: 'mono' }, { key: 'client_id', label: '客户端', kind: 'client' },
      { key: 'is_close', label: '启用状态', kind: 'inverseOnline' },
      ...optional({ key: 'location', label: '匹配路径', kind: 'mono' }, { key: 'host', label: '域名', kind: 'title' },
        { key: 'scheme', label: '协议', kind: 'mode' }, connected,
        { key: 'now_rate_total_bps', label: '实时速率', kind: 'bytes' }, { key: 'service_total_bytes', label: '累计流量', kind: 'bytes' },
        expiry, connections, ...quotas, ...directionalLimits),
    ],
  },
};
