export interface ResourceSpec {
  resource: 'clients' | 'tunnels' | 'hosts';
  title: string;
  description: string;
  columns: Array<{ key: string; label: string; kind?: string }>;
}

export const creatableTunnelModes = [
  { value: 'tcp', label: 'TCP 端口转发' },
  { value: 'udp', label: 'UDP 端口转发' },
  { value: 'mixProxy', label: '混合代理（HTTP / Socks5）' },
  { value: 'secret', label: 'Secret 隧道' },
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
  httpProxy: '仅提供 HTTP 代理入口',
  socks5: '仅提供 SOCKS5 代理入口，支持 TCP 和 UDP',
  tcpTrans: '转发由系统重定向的 TCP 连接，需要受支持的系统和防火墙规则',
};

export const resourceSpecs: Record<ResourceSpec['resource'], ResourceSpec> = {
  clients: {
    resource: 'clients', title: '客户端', description: '管理接入节点、认证和资源配额',
    columns: [
      { key: 'id', label: 'ID', kind: 'id' }, { key: 'remark', label: '备注', kind: 'title' },
      { key: 'status', label: '启用状态', kind: 'online' },
      { key: 'is_connect', label: '连接', kind: 'online' }, { key: 'addr', label: '地址', kind: 'mono' },
      { key: 'now_conn', label: '连接数', kind: 'number' }, { key: 'total_now_rate_total_bps', label: '实时速率', kind: 'bytes' },
      { key: 'total_bytes', label: '累计流量', kind: 'bytes' }, { key: 'expire_at', label: '到期', kind: 'time' },
    ],
  },
  tunnels: {
    resource: 'tunnels', title: '隧道', description: '管理 TCP、UDP、混合代理与 P2P 服务',
    columns: [
      { key: 'id', label: 'ID', kind: 'id' }, { key: 'remark', label: '备注', kind: 'title' },
      { key: 'mode', label: '模式', kind: 'mode' }, { key: 'client_id', label: '客户端', kind: 'client' },
      { key: 'port', label: '服务端口', kind: 'number' }, { key: 'target', label: '目标', kind: 'mono' },
      { key: 'run_status', label: '状态', kind: 'online' }, { key: 'now_rate_total_bps', label: '实时速率', kind: 'bytes' },
      { key: 'service_total_bytes', label: '累计流量', kind: 'bytes' },
    ],
  },
  hosts: {
    resource: 'hosts', title: '域名代理', description: '管理 HTTP/HTTPS 域名、证书和请求改写',
    columns: [
      { key: 'id', label: 'ID', kind: 'id' }, { key: 'host', label: '域名', kind: 'title' },
      { key: 'scheme', label: '协议', kind: 'mode' }, { key: 'client_id', label: '客户端', kind: 'client' },
      { key: 'location', label: '匹配路径', kind: 'mono' },
      { key: 'target', label: '目标', kind: 'mono' }, { key: 'is_close', label: '状态', kind: 'inverseOnline' },
      { key: 'now_rate_total_bps', label: '实时速率', kind: 'bytes' }, { key: 'service_total_bytes', label: '累计流量', kind: 'bytes' },
    ],
  },
};
