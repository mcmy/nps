import { useEffect, useState } from 'react';
import { actionRequest, pageData } from '../lib/api';
import { getLaunchCore, type LaunchCore } from '../lib/launch';
import { copyText } from '../lib/clipboard';
import { useI18n } from '../lib/i18n';
import type { ActionEntry, AnyRecord, Discovery } from '../lib/types';
import { ConfirmDialog } from './Overlay';

type Notify = (message: string, type?: 'success' | 'error') => void;
type ActionProps = { discovery: Discovery; actions: Map<string, ActionEntry>; notify: Notify };

export function GlobalSettings({ discovery, actions, notify }: ActionProps) {
  const { t } = useI18n();
  const [data, setData] = useState<AnyRecord>();
  const [file, setFile] = useState<File>();
  const [busy, setBusy] = useState(false);
  const [confirm, setConfirm] = useState<{ label: string; run: () => Promise<unknown> }>();
  const [reload, setReload] = useState<AnyRecord>();
  async function load() {
    setData(await pageData(discovery, 'global/index'));
  }
  useEffect(() => { void load().catch(error => notify(error.message, 'error')); }, [discovery, notify]);
  if (!data) return <p role="status">{t('载入中')}</p>;
  const change = (key: string, value: string) => setData(previous => ({ ...previous, [key]: value }));
  async function run(operation: () => Promise<unknown>) {
    setBusy(true);
    try {
      await operation();
      await load();
    } catch (error) { notify((error as Error).message, 'error'); }
    finally { setBusy(false); setConfirm(undefined); }
  }
  return <div className="page-enter">
    <header className="page-header"><h1>{t('全局设置')}</h1></header>
    <form className="panel editor-group" onSubmit={event => {
      event.preventDefault();
      const form = Object.fromEntries(new FormData(event.currentTarget));
      void run(async () => notify((await actionRequest(actions, 'global', 'save', {}, form)).msg));
    }}>
      <h2>{t('访问控制和配额')}</h2>
      <div className="form-grid">
        <label className="field">{t('名单优先级')}<select name="globalIpListPriority" value={data.globalIpListPriority || 0} onChange={event => change('globalIpListPriority', event.target.value)}>
          <option value="0">{t('黑名单优先')}</option><option value="1">{t('白名单优先')}</option>
        </select></label>
        {['globalMaxConn', 'globalRateLimit'].map((key, i) => <label className="field" key={key}>{t(i ? '速率上限（KB/s）' : '最大连接数')}
          <input name={key} min="0" type="number" value={data[key] || 0} onChange={event => change(key, event.target.value)} />
        </label>)}
        {['globalBlackIpList', 'globalWhiteIpList'].map((key, i) => <label className="field full" key={key}>{t(i ? 'IP 白名单' : 'IP 黑名单')}
          <textarea name={key} value={data[key] || ''} onChange={event => change(key, event.target.value)} rows={5} />
        </label>)}
      </div>
      <button type="submit" className="btn primary" disabled={busy || !actions.has('global:save')}>{t('保存')}</button>
    </form>
    {actions.has('global:reload') && <section className="panel editor-group">
      <h2>{t('服务端配置')}</h2>
      <button className="btn" disabled={busy} onClick={() => void run(async () => {
        const result = await actionRequest(actions, 'global', 'reload');
        setReload(result.report);
        notify(result.msg);
      })}>{t('重载配置')}</button>
      {reload && <pre className="console-output">{JSON.stringify(reload, null, 2)}</pre>}
    </section>}
    {actions.has('global:update_geo') && <section className="panel editor-group">
      <h2>{t('地理数据库')}</h2>
      {(data.geo?.Files || []).map((entry: AnyRecord) => <div className="row-actions" key={entry.Name}>
        <strong>{entry.Name}</strong><span>{entry.Version || '—'}</span>
        <button className="btn" disabled={busy} onClick={() => setConfirm({ label: t('更新地理数据库') + ' · ' + entry.Name,
          run: async () => notify((await actionRequest(actions, 'global', 'update_geo', { name: entry.Name })).msg) })}>{t('更新')}</button>
      </div>)}
    </section>}
    {(actions.has('global:import') || actions.has('global:export')) && <section className="panel editor-group">
      <h2>{t('导入和导出')}</h2>
      {actions.has('global:export') && <a className="btn" href={actions.get('global:export')!.path}>{t('导出配置')}</a>}
      {actions.has('global:import') && <div className="row-actions">
        <input aria-label={t('配置文件')} type="file" accept=".json,application/json" onChange={event => setFile(event.target.files?.[0])} />
        <button className="btn" disabled={!file || busy} onClick={() => setConfirm({ label: t('导入配置') + ' · ' + file?.name,
          run: async () => notify((await actionRequest(actions, 'global', 'import', {}, { data: await file!.text() })).msg) })}>{t('导入配置')}</button>
      </div>}
    </section>}
    {confirm && <ConfirmDialog title={confirm.label} message={confirm.label} busy={busy} onCancel={() => setConfirm(undefined)}
      onConfirm={() => void run(confirm.run)} />}
  </div>;
}

export function InstallCommands({ discovery, notify, onClose }: { discovery: Discovery; notify: Notify; onClose: () => void }) {
  const { t } = useI18n();
  const [core, setCore] = useState<LaunchCore>();
  const [image, setImage] = useState('');
  useEffect(() => {
    void getLaunchCore(discovery.app.web_base_url).then(setCore).catch(error => notify(error.message, 'error'));
  }, [discovery, notify]);
  const command = core?.serverDocker(image) || '';
  const scenarios = [
    ['域名转发', '把域名解析到 NPS 服务器。在客户端的域名代理页添加域名和目标，例如 a.example.com → 127.0.0.1:81，b.example.com → 127.0.0.1:82。使用 HTTPS 时配置 HTTPS 监听端口及证书来源。'],
    ['TCP 隧道', '在客户端的隧道页创建 TCP 端口转发。将服务端端口 8001 指向内网 10.1.50.101:22，访问时对 NPS 的公开地址执行 ssh -p 8001。'],
    ['UDP 隧道', '在客户端的隧道页创建 UDP 端口转发。将服务端端口 53 指向内网 DNS 10.1.50.102:53，查询时将 NPS 的公开地址作为 DNS 服务器。'],
    ['混合代理', '创建混合代理并指定服务端端口，例如 8004。启用需要的 HTTP 或 SOCKS5 协议，配置代理认证和目标访问规则，在外网将 NPS 的公开地址和端口设为代理。'],
  ];
  return <section className="page-enter">
    <header className="page-header"><h1>{t('安装命令')}</h1><button className="btn" onClick={onClose}>{t('返回控制台')}</button></header>
    <section className="panel editor-group">
      <h2>{t('NPS 服务端 Docker 命令')}</h2>
      <label className="field">{t('Docker 镜像')}
        <input id="server-docker-image" placeholder="ghcr.io/mcmy/nps-server" value={image} onChange={event => setImage(event.target.value)} />
      </label>
      {core && !command && <p role="alert">{t('请输入有效的 Docker 镜像名')}</p>}
      <pre id="server-docker-command" className="console-output">{command}</pre>
      <div className="row-actions">
        <button className="btn" disabled={!command} onClick={async () => {
          try { await copyText(command); notify(t('已复制')); }
          catch (error) { notify((error as Error).message, 'error'); }
        }}>{t('复制')}</button>
        <a className="btn" href="https://d-jy.net/docs/nps/" target="_blank" rel="noreferrer">{t('项目文档')}</a>
      </div>
    </section>
    <section className="panel editor-group">
      <h2>{t('配置示例')}</h2>
      <p>{t('创建客户端后，在该行打开连接命令，用生成的命令在内网运行 NPC。一个客户端可以配置多个隧道和域名。')}</p>
      {scenarios.map(([title, instruction]) => <details className="editor-group" key={title}><summary>{t(title)}</summary><p>{t(instruction)}</p></details>)}
    </section>
  </section>;
}
