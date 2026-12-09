import JSEncrypt from 'jsencrypt';
import type { ActionEntry, AnyRecord, ApiEnvelope, Discovery } from './types';

export function baseFromLocation() {
  return document.querySelector<HTMLMetaElement>('meta[name="nps-base-url"]')?.content || '';
}

export const versionNotice = 'nps-version-changed';
const renderedVersion = document.querySelector<HTMLMetaElement>('meta[name="nps-version"]')?.content;

export async function consoleFetch(url: string, init?: RequestInit) {
  const response = await fetch(url, init);
  const version = response.headers.get('X-NPS-Version');
  if (version && renderedVersion && version !== renderedVersion) {
    window.dispatchEvent(new CustomEvent(versionNotice, { detail: version }));
  }
  return response;
}

export async function request<T = any>(url: string, init: RequestInit = {}): Promise<T> {
  const headers = new Headers(init.headers);
  headers.set('Accept', 'application/json');
  if (init.body && !(init.body instanceof URLSearchParams) && !(init.body instanceof FormData)) {
    headers.set('Content-Type', 'application/json');
  }
  const response = await consoleFetch(url, { credentials: 'same-origin', cache: 'no-store', ...init, headers });
  if (!response.headers.get('content-type')?.includes('json')) {
    throw new Error(response.status === 401 ? 'Session expired' : response.statusText || 'Invalid response');
  }
  const payload = await response.json();
  if (!response.ok || payload?.status === 0 || payload?.code === 0) {
    throw new Error(payload?.msg || payload?.message || payload?.error || response.statusText || '请求失败');
  }
  return (payload as ApiEnvelope<T>)?.data ?? payload;
}

export async function requestBlob(url: string) {
  const response = await consoleFetch(url, { credentials: 'same-origin' });
  if (!response.ok || !response.headers.get('content-type')?.startsWith('image/')) {
    throw new Error(response.statusText || '二维码生成失败');
  }
  return response.blob();
}

const actionNames: Record<string, string> = {
  'client/list': 'clients:list', 'client/getclient': 'clients:read',
  'client/add': 'clients:create', 'client/edit': 'clients:update',
  'client/pingclient': 'clients:ping', 'client/qr': 'clients:qrcode',
  'client/changestatus': 'clients:status', 'client/del': 'clients:delete',
  'client/update': 'clients:upgrade', 'client/savelaunch': 'clients:save_launch',
  'client/clear': 'clients:clear', 'client/kick': 'clients:kick',
  'index/savelaunch': 'tunnels:save_launch',
  'index/reloadshaping': 'system:reload_shaping', 'index/updateserver': 'system:update',
  'index/gettunnel': 'tunnels:list', 'index/getonetunnel': 'tunnels:read',
  'index/add': 'tunnels:create', 'index/edit': 'tunnels:update', 'index/del': 'tunnels:delete',
  'index/start': 'tunnels:start', 'index/stop': 'tunnels:stop', 'index/clear': 'tunnels:clear',
  'index/hostlist': 'hosts:list', 'index/gethost': 'hosts:read',
  'index/addhost': 'hosts:create', 'index/edithost': 'hosts:update', 'index/delhost': 'hosts:delete',
  'index/starthost': 'hosts:start', 'index/stophost': 'hosts:stop', 'index/clearhost': 'hosts:clear',
  'index/certsuggestion': 'hosts:cert_suggestion', 'index/hostmatch': 'hosts:match',
  'index/hostpreview': 'hosts:preview', 'index/hostmove': 'hosts:move', 'index/hostexclude': 'hosts:exclude',
  'global/save': 'global:save', 'global/export': 'global:export', 'global/import': 'global:import',
  'global/updategeo': 'global:update_geo', 'global/reload': 'global:reload',
  'live/status': 'system:live',
  'global/banlist': 'security_bans:list', 'global/unban': 'security_bans:delete',
  'global/unbanall': 'security_bans:delete_all', 'global/banclean': 'security_bans:clean',
};

export async function getDiscovery(): Promise<Discovery> {
  const base = baseFromLocation();
  const bootstrap = await request<AnyRecord>(base + '/api/v1/auth/bootstrap');
  const routes = { ...bootstrap.routes, ip_register: base + '/ip/register' };
  const actions: ActionEntry[] = [];
  for (const entry of bootstrap.actions) {
    const key = entry.controller + '/' + entry.name;
    if (key === 'index/stats' && bootstrap.session.is_admin) routes.overview = entry.api_path;
    if (key === 'login/verify') routes.session = entry.api_path;
    if (key === 'login/register') routes.register = entry.api_path;
    if (key === 'login/logout') routes.logout = entry.api_path;
    const match = actionNames[key];
    if (match) {
      const [resource, action] = match.split(':');
      actions.push({ resource, action, method: entry.method, path: entry.api_path });
    }
  }
  return { ...bootstrap, app: { ...bootstrap.app, web_base_url: base }, routes, actions, actionCount: bootstrap.actions.length } as Discovery;
}

export async function loginForm(discovery: Discovery, registering: boolean) {
  const action = registering ? 'register' : 'index';
  return pageData(discovery, 'login/' + action);
}

export function pageData(discovery: Discovery, page: string, params: Record<string, string> = {}) {
  return request<AnyRecord>(discovery.routes.page + '/' + page + '?' + new URLSearchParams(params));
}

export async function submitLogin(lastAttempt: { current: number }, challenge: { current: number }, discovery: Discovery, meta: AnyRecord, values: Record<string, FormDataEntryValue>, captcha: { id: string; url: string } | null, registering: boolean) {
  const password = String(values.password || '');
  const totp = String(values.totp || '').trim();
  const started = Date.now();
  const { time } = await request<{ time: number }>(discovery.routes.get_time);
  const offset = time * 1000 - (started + Date.now()) / 2;
  const encryptor = new JSEncrypt();
  encryptor.setPublicKey(meta.public_key);
  const form = new URLSearchParams({ username: String(values.username || '').trim() });
  const answer = String(values.captcha_answer || '');
  if (captcha) {
    form.set('captcha_id', captcha.id);
    form.set('captcha', answer + totp);
  }
  let bits = registering ? 0 : challenge.current || (meta.pow_enable || captcha && !answer && totp ? Number(meta.pow_bits) : 0);
  const endpoint = registering ? discovery.routes.register : discovery.routes.session;
  let nonce = meta.login_nonce;
  let retried = false;
  for (;;) {
    if (!registering) {
      const wait = Number(meta.login_delay) - (Date.now() - lastAttempt.current);
      if (wait > 0) await new Promise(resolve => window.setTimeout(resolve, wait));
    }
    const payload = JSON.stringify({ n: nonce, t: Math.round(Date.now() + offset), p: captcha ? password : password + totp });
    const encrypted = encryptor.encrypt(payload);
    if (!encrypted) throw new Error('无法初始化登录加密');
    form.set('password', encrypted);
    if (bits > 0) {
      form.set('bits', String(bits));
      form.set('powx', await findPoW(discovery.routes.static_base, encrypted, bits));
    }
    if (!registering) lastAttempt.current = Date.now();
    const response = await consoleFetch(endpoint, { method: 'POST', credentials: 'same-origin', body: form });
    const result = await response.json();
    if (response.ok && result.status === 1) return;
    const nextBits = result.bits;
    if (!registering && result.status === 0 && typeof result.nonce === 'string' && result.nonce &&
      Number.isInteger(nextBits) && nextBits >= 1 && nextBits <= 256) {
      challenge.current = nextBits;
      // The server may have consumed the captcha. The form gets a new one
      // before the next submission, which will use this challenge's bits.
      if (!captcha && !retried && bits !== nextBits) {
        retried = true;
        nonce = result.nonce;
        bits = nextBits;
        continue;
      }
    }
    throw new Error(result.msg || response.statusText || '登录失败');
  }
}

function findPoW(staticBase: string, encrypted: string, bits: number): Promise<string> {
  return new Promise((resolve, reject) => {
    const worker = new Worker(staticBase + '/shared/pow-worker.js');
    const timeout = window.setTimeout(fail, 60_500);
    function finish() {
      window.clearTimeout(timeout);
      worker.terminate();
    }
    function fail() {
      finish();
      reject(new Error('安全校验计算超时，请稍后重试'));
    }
    worker.onmessage = ({ data }) => {
      if (data.ok) {
        finish();
        resolve(String(data.nonce));
      } else if (!data.progress) fail();
    };
    worker.onerror = fail;
    worker.postMessage({ encPwd: encrypted, bits, timeout: 60_000 });
  });
}

export function actionMap(discovery: Discovery) {
  return new Map(discovery.actions.map(entry => [entry.resource + ':' + entry.action, entry]));
}

export async function actionRequest(actions: Map<string, ActionEntry>, resource: string, action: string, params: AnyRecord = {}, body: AnyRecord = {}, signal?: AbortSignal) {
  const spec = actions.get(resource + ':' + action);
  if (!spec) throw new Error('当前账号没有执行此操作的权限');
  const form = new URLSearchParams();
  for (const [key, value] of Object.entries({ ...body, ...params })) {
    if (value !== undefined && value !== null) form.set(key, String(value));
  }
  return spec.method === 'GET' ? request(spec.path + '?' + form, { signal }) : request(spec.path, { method: spec.method, body: form, signal });
}

export function normalizeLegacyKeys(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(normalizeLegacyKeys);
  if (!value || typeof value !== 'object') return value;
  return Object.fromEntries(Object.entries(value).map(([key, child]) => [
    key.replace(/([A-Z]+)([A-Z][a-z])/g, '$1_$2').replace(/([a-z\d])([A-Z])/g, '$1_$2').toLowerCase(),
    normalizeLegacyKeys(child),
  ]));
}
