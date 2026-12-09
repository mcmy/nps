import type { AnyRecord, Discovery } from './types';
import { creatableTunnelModes } from './resources.ts';

export type Resource = 'clients' | 'tunnels' | 'hosts';
export type Field = {
  key: string; label: string; path?: string; options?: string[]; area?: boolean; numeric?: boolean;
  secret?: boolean; required?: boolean; default?: string; group?: string;
  admin?: boolean; feature?: string; modes?: string[]; edit?: boolean;
};

const yesNo = ['0', '1'];
const listenerModes = creatableTunnelModes.map(mode => mode.value).filter(mode => !['secret', 'clientlink'].includes(mode));
const proxyModes = ['mixProxy', 'httpProxy', 'socks5'];
const chains = ['', 'affinity', 'session_affinity', 'spread_eta', 'spread_round_robin', 'spread_rate_weighted'];
const schedulerLabels = { '': '默认', affinity: '目标亲和', session_affinity: '会话亲和', spread_eta: '最短预计完成时间', spread_round_robin: '轮询', spread_rate_weighted: '按速率加权' };
const acl: Field[] = [
  { key: 'iplistpriority', label: '名单优先级', options: yesNo, path: 'IpListPriority' },
  { key: 'blackiplist', label: 'IP 黑名单', area: true, path: 'BlackIpList' },
  { key: 'whiteiplist', label: 'IP 白名单', area: true, path: 'WhiteIpList' },
  { key: 'registered_only', label: '仅允许已登记 IP', options: yesNo, path: 'RegisteredOnly' },
];
const limits: Field[] = [
  { key: 'flow_limit', label: '流量上限（MB）', numeric: true, path: 'Flow.FlowLimit', feature: 'allow_flow_limit' },
  { key: 'time_limit', label: '到期时间', path: 'Flow.TimeLimit', feature: 'allow_time_limit' },
  { key: 'max_conn', label: '最大连接数', numeric: true, path: 'MaxConn', feature: 'allow_connection_num_limit' },
  { key: 'flow_reset', label: '重置流量', options: yesNo, edit: true },
];
const health: Field[] = [
  { key: 'health_check', label: '健康检查', options: yesNo, path: 'HealthConfig.Enabled' },
  { key: 'health_check_type', label: '检查协议', options: ['tcp', 'http', 'https'], path: 'HealthConfig.Type' },
  { key: 'health_check_path', label: '检查路径', path: 'HealthConfig.Path', default: '/' },
  { key: 'health_check_interval', label: '检查间隔（秒）', numeric: true, path: 'HealthConfig.Interval', default: '10' },
  { key: 'health_check_timeout', label: '检查超时（秒）', numeric: true, path: 'HealthConfig.Timeout', default: '3' },
  { key: 'health_check_max_fail', label: '最大失败次数', numeric: true, path: 'HealthConfig.MaxFail', default: '3' },
];
const grouped = (group: string, fields: Field[]) => fields.map(field => ({ ...field, group }));

const client: Field[] = [
  { key: 'remark', label: '备注', path: 'Remark' },
  { key: 'vkey', label: '验证密钥', path: 'VerifyKey', admin: true },
  { key: 'u', label: '代理默认用户名', path: 'Cnf.U' },
  { key: 'p', label: '代理默认密码', path: 'Cnf.P', secret: true },
  { key: 'web_username', label: 'Web 登录用户名', path: 'WebUserName', feature: 'allow_user_change_username' },
  { key: 'web_password', label: 'Web 登录密码', path: 'WebPassword', secret: true, feature: 'allow_user_login' },
  { key: 'web_totp_secret', label: 'Web TOTP 密钥', path: 'WebTotpSecret', secret: true, feature: 'allow_user_login' },
  { key: 'compress', label: '压缩', options: ['0', 'snappy', 'zstd'] },
  { key: 'crypt', label: '加密', options: yesNo, path: 'Cnf.Crypt', default: '1' },
  { key: 'config_conn_allow', label: '允许客户端配置连接', options: yesNo, path: 'ConfigConnAllow', default: '1' },
  { key: 'shaping', label: '流量整形', options: yesNo, path: 'Cnf.Shaping', feature: 'shaping_enabled' },
  { key: 'scheduler_down', label: '下行调度', options: chains, path: 'Cnf.SchedulerDown' },
  { key: 'scheduler_up', label: '上行调度', options: chains, path: 'Cnf.SchedulerUp' },
  ...grouped('配额', [
    ...limits.map(field => ({ ...field, admin: true })),
    { key: 'rate_limit', label: '速率上限（KB/s）', numeric: true, path: 'RateLimit', feature: 'allow_rate_limit', admin: true },
    { key: 'max_tunnel', label: '最大隧道数', numeric: true, path: 'MaxTunnelNum', feature: 'allow_tunnel_num_limit', admin: true },
  ]),
  ...grouped('安全', [
    { key: 'register_key', label: '登记密钥', path: 'RegisterKey' },
    { key: 'register_max_hours', label: '登记有效时长上限（小时）', numeric: true, path: 'RegisterMaxHours' },
    ...acl,
  ]),
];

const combinedRate: Field = { key: 'combined_rate_limit', label: '本条目所有中转连接双向合计上限（KiB/s，0 不限）', numeric: true, path: 'CombinedRateLimit', feature: 'allow_rate_limit', group: '配额' };

const common: Field[] = [
  { key: 'remark', label: '备注', path: 'Remark' },
  { key: 'target', label: '目标地址', path: 'Target.TargetStr', area: true },
  ...grouped('网络', [
    { key: 'proxy_protocol', label: 'Proxy Protocol', path: 'Target.ProxyProtocol', options: ['0', '1', '2'] },
    { key: 'local_proxy', label: '目标连接来源', path: 'Target.LocalProxy', options: yesNo, feature: 'allow_local_proxy' },
    { key: 'compress', label: '压缩', options: ['', 'snappy', 'zstd', 'off'], path: 'Compress' },
  ]),
  ...grouped('配额', [
    ...limits,
    { key: 'upload_limit', label: '上传上限（KB/s）', numeric: true, path: 'UploadLimit', feature: 'allow_rate_limit' },
    { key: 'download_limit', label: '下载上限（KB/s）', numeric: true, path: 'DownloadLimit', feature: 'allow_rate_limit' },
  ]),
  ...grouped('安全', [{ key: 'auth', label: '代理认证', area: true, path: 'UserAuth.Content' }, ...acl]),
  ...grouped('健康检查', health),
];

const tunnel: Field[] = [
  { key: 'remark', label: '备注', path: 'Remark' },
  { key: 'type', label: '模式', options: creatableTunnelModes.map(mode => mode.value), path: 'Mode', default: 'tcp' },
  { key: 'port', label: '服务端口', path: 'Ports', modes: listenerModes },
  { key: 'server_ip', label: '监听地址', path: 'ServerIp', feature: 'allow_multi_ip', modes: listenerModes },
  { key: 'link_port', label: '客户端 A 的监听端口', path: 'Port', modes: ['clientlink'], numeric: true, required: true },
  { key: 'link_listen_ip', label: '客户端 A 的监听地址', path: 'ServerIp', modes: ['clientlink'], default: '127.0.0.1', required: true },
  { key: 'link_client_id', label: '客户端 B（目标端）', path: 'LinkClientID', modes: ['clientlink'] },
  { key: 'link_target_port', label: '客户端 B 的回环端口', path: 'LinkTargetPort', modes: ['clientlink'], numeric: true, required: true },
  { key: 'link_protocol', label: '监听协议', path: 'LinkProtocol', modes: ['clientlink'], options: ['tcp', 'udp', 'all'] },
  { key: 'link_mode', label: '连接方式', path: 'LinkMode', modes: ['clientlink'], options: ['auto', 'relay', 'direct'] },
  { ...combinedRate, modes: [...listenerModes, 'secret'] },
  { key: 'link_rate_limit', label: '中转双向合计上限（KiB/s）', path: 'LinkRateLimit', modes: ['clientlink'], numeric: true, group: '配额', feature: 'allow_rate_limit', admin: true },
  ...grouped('路由', [
    { key: 'target_type', label: '目标协议', path: 'TargetType', options: ['all', 'tcp', 'udp'], modes: ['secret'] },
    { key: 'no_relay', label: '中继策略', path: 'NoRelay', options: yesNo, modes: ['secret'] },
    { key: 'enable_http', label: '启用 HTTP 代理', path: 'HttpProxy', options: yesNo, default: '1', modes: ['mixProxy'] },
    { key: 'enable_socks5', label: '启用 SOCKS5', path: 'Socks5Proxy', options: yesNo, default: '1', modes: ['mixProxy'] },
    ...common.filter(field => field.key === 'target' || field.group === '网络'),
    { key: 'proxy_protocol_each', label: 'UDP 包的 Proxy Protocol 标头', path: 'Target.ProxyProtocolEach', options: yesNo, modes: ['udp'] },
  ]),
  ...grouped('安全', [
    { key: 'password', label: '识别密钥', path: 'Password', modes: ['secret'] },
    { key: 'dest_acl_mode', label: '目标访问控制', path: 'DestAclMode', options: ['0', '1', '2'], modes: [...proxyModes, 'secret'] },
    { key: 'dest_acl_rules', label: '目标访问规则', path: 'DestAclRules', area: true, modes: [...proxyModes, 'secret'] },
  ]),
  ...common.filter(field => field.key !== 'remark' && field.key !== 'target' && field.group !== '网络'),
];

const host: Field[] = [
  { key: 'host', label: '域名', path: 'Host', required: true },
  { key: 'scheme', label: '协议', path: 'Scheme', options: ['all', 'http', 'https'] },
  combinedRate,
  ...common.filter(field => field.group !== '网络'),
  ...grouped('请求处理', [
    ...common.filter(field => field.group === '网络'),
    { key: 'location', label: '匹配路径（含类型前缀）', path: 'Location', default: '/' },
    { key: 'path_rewrite', label: '路径改写', path: 'PathTemplate' },
    { key: 'priority', label: '路由优先级', path: 'Priority' },
    { key: 'subtree', label: '继承到子域名', path: 'Subtree', options: yesNo },
    { key: 'subtree_exclude', label: '排除子域名', path: 'SubtreeExclude', area: true },
    { key: 'redirect_url', label: '重定向地址', path: 'RedirectURL' },
    { key: 'hostchange', label: 'Host 改写', path: 'HostChange' },
    { key: 'header', label: '请求头操作', path: 'HeaderChange', area: true },
    { key: 'resp_header', label: '响应头操作', path: 'RespHeaderChange', area: true },
    { key: 'auto_cors', label: '自动 CORS', path: 'AutoCORS', options: yesNo },
    { key: 'compat_mode', label: '兼容模式', path: 'CompatMode', options: yesNo },
    { key: 'target_is_https', label: 'HTTPS 上游', path: 'TargetIsHttps', options: yesNo },
  ]),
  ...grouped('TLS', [
    { key: 'https_just_proxy', label: 'TLS 透传', path: 'HttpsJustProxy', options: yesNo },
    { key: 'tls_offload', label: 'TLS 卸载', path: 'TlsOffload', options: yesNo },
    { key: 'auto_ssl', label: '自动申请证书', path: 'AutoSSL', options: yesNo },
    { key: 'auto_https', label: '自动跳转 HTTPS', path: 'AutoHttps', options: yesNo },
    { key: 'cert_file', label: '证书内容或路径', path: 'CertFile', area: true },
    { key: 'key_file', label: '私钥内容或路径', path: 'KeyFile', area: true },
  ]),
];

export const resourceFields = { clients: client, tunnels: tunnel, hosts: host };

export function fieldOptionLabel(field: Field, option: string) {
  if (field.key === 'type') return creatableTunnelModes.find(mode => mode.value === option)?.label ?? option;
  const labels = optionLabels[field.key];
  if (labels) return labels[option] ?? option;
  if (field.options === yesNo) return option === '1' ? '启用' : option === '0' ? '禁用' : option;
  return option || '默认';
}

const optionLabels: Record<string, Record<string, string>> = {
  iplistpriority: { '0': '黑名单优先', '1': '白名单优先' },
  proxy_protocol: { '0': '禁用', '1': 'PROXY Protocol v1', '2': 'PROXY Protocol v2' },
  proxy_protocol_each: { '0': '仅第一个数据包', '1': '每个数据包' },
  dest_acl_mode: { '0': '禁用', '1': '白名单', '2': '黑名单' },
  no_relay: { '0': '允许中继', '1': '仅允许直连' },
  local_proxy: { '0': '由客户端连接', '1': '由服务端连接' },
  flow_reset: { '0': '保留计数', '1': '保存时重置' },
  compress: { '': '继承客户端设置', '0': '禁用', off: '禁用', snappy: 'Snappy', zstd: 'Zstandard' },
  target_type: { all: 'TCP / UDP', tcp: 'TCP', udp: 'UDP' },
  link_protocol: { all: 'TCP / UDP', tcp: 'TCP', udp: 'UDP' },
  link_mode: { auto: '自动', relay: '仅中转', direct: '仅直连' },
  scheme: { all: 'HTTP / HTTPS', http: 'HTTP', https: 'HTTPS' },
  health_check_type: { tcp: 'TCP', http: 'HTTP', https: 'HTTPS' },
  scheduler_up: schedulerLabels,
  scheduler_down: schedulerLabels,
};

const entityValues: Record<string, string> = { '&amp;': '&', '&lt;': '<', '&gt;': '>', '&#34;': '"', '&#39;': "'" };
const storedEscaped = new Set(['remark', 'target', 'server_ip', 'password', 'host', 'header', 'resp_header', 'hostchange', 'redirect_url', 'cert_file', 'key_file']);

export function fieldValue(field: Field, resource: Resource, raw: AnyRecord, editing: boolean) {
  if (field.key === 'time_limit') return raw.time_limit_local || '';
  if (field.key === 'compress' && resource === 'clients' && editing) {
    return raw.Cnf?.Compress ? raw.Cnf?.CompressAlg || 'snappy' : '0';
  }
  let value = field.path?.split('.').reduce<any>((entry, key) => entry?.[key], raw);
  if (field.key === 'port' && !value && raw.Port) value = raw.Port;
  if (typeof value === 'boolean') return value ? '1' : '0';
  if (Array.isArray(value)) return value.join('\n');
  if (value == null || value === '' && field.options && !field.options.includes('')) return field.default ?? field.options?.[0] ?? '';
  const text = String(value);
  return storedEscaped.has(field.key) ? text.replace(/&(?:amp|lt|gt|#34|#39);/g, entity => entityValues[entity]) : text;
}

export function visibleField(field: Field, discovery: Discovery, editing: boolean, values: Record<string, string>) {
  const mode = values.type;
  if (mode === 'clientlink' && !field.modes && !['remark', 'type'].includes(field.key) && field.group !== '配额') return false;
  if (field.edit && !editing || field.admin && !discovery.session.is_admin) return false;
  if (field.modes && !field.modes.includes(mode)) return false;
  if (mode) {
    if (field.key === 'target') return ['tcp', 'udp', 'secret'].includes(mode);
    if (field.key === 'proxy_protocol') return ['tcp', 'udp', 'tcpTrans'].includes(mode);
    if (field.key === 'auth') return proxyModes.includes(mode);
    if (field.key === 'proxy_protocol_each' && values.proxy_protocol === '0') return false;
    if (field.key === 'dest_acl_rules' && values.dest_acl_mode === '0') return false;
    if (acl.some(option => option.key === field.key) && mode === 'secret') return false;
    if (field.key.startsWith('health_check') && mode !== 'tcp') return false;
  }
  if (field.key.startsWith('health_check_') && values.health_check !== '1') return false;
  if (field.key === 'health_check_path' && values.health_check_type === 'tcp') return false;
  if (field.key === 'local_proxy' && proxyModes.includes(mode)) return false;
  if (field.key === 'local_proxy') return !!discovery.features.allow_local_proxy && (discovery.session.is_admin || !!discovery.features.allow_user_local);
  if (field.key === 'web_username' && !discovery.features.allow_user_login) return false;
  return !field.feature || !!discovery.features[field.feature] || field.key === 'web_username' && discovery.session.is_admin;
}
