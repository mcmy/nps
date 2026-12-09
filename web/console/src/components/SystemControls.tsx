import { AlertCircle, CheckCircle2, Download, FileUp, Upload, X } from 'lucide-react';
import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { actionRequest, consoleFetch, pageData } from '../lib/api';
import { getLaunchCore, type LaunchCore } from '../lib/launch';
import { useDraft, useSaveShortcut } from '../lib/draft';
import { copyText } from '../lib/clipboard';
import { useI18n } from '../lib/i18n';
import type { ActionEntry, AnyRecord, Discovery } from '../lib/types';
import { ConfirmDialog } from './Overlay';
import SinglePicker from './SinglePicker';

type Notify = (message: string, type?: 'success' | 'error') => void;
type ActionProps = { discovery: Discovery; actions: Map<string, ActionEntry>; notify: Notify };

export function GlobalSettings({ discovery, actions, notify }: ActionProps) {
  const { t } = useI18n();
  const globalForm = useRef<HTMLFormElement>(null);
  const [baseline, setBaseline] = useState('');
  const [data, setData] = useState<AnyRecord>();
  const [file, setFile] = useState<File>();
  const fileInput = useRef<HTMLInputElement>(null);
  const importButton = useRef<HTMLButtonElement>(null);
  const importFinished = useRef(false);
  const [busy, setBusy] = useState(false);
  const [exporting, setExporting] = useState(false);
  const [confirm, setConfirm] = useState<{ label: string; message: string; run: () => Promise<unknown>; refresh?: boolean }>();
  const [transferResult, setTransferResult] = useState<{ message: string; error?: boolean }>();
  const [reload, setReload] = useState<AnyRecord>();
  const signature = (value: AnyRecord) => JSON.stringify([
    value.globalIpListPriority || 0, value.globalMaxConn || 0, value.globalRateLimit || 0, value.globalBlackIpList || '', value.globalWhiteIpList || '',
  ].map(String));
  const dirty = !!data && signature(data) !== baseline;
  useDraft(dirty, busy);
  useSaveShortcut(() => globalForm.current?.requestSubmit(), !!data && !busy && !confirm && actions.has('global:save'));
  async function load(preserve = false) {
    const next = await pageData(discovery, 'global/index');
    if (preserve) setData(previous => previous && ({ ...previous, geo: next.geo }));
    else {
      setBaseline(signature(next));
      setData(next);
    }
  }
  useEffect(() => { void load().catch(error => notify(error.message, 'error')); }, [discovery, notify]);
  useLayoutEffect(() => {
    if (busy || confirm || !importFinished.current) return;
    importFinished.current = false;
    // The dialog is gone and both controls now reflect the completed import.
    (file ? importButton.current : fileInput.current)?.focus({ preventScroll: true });
  }, [busy, confirm, file]);
  if (!data) return <p role="status">{t('载入中')}</p>;
  const change = (key: string, value: string) => setData(previous => ({ ...previous, [key]: value }));
  async function run(operation: () => Promise<unknown>, refresh = true) {
    setBusy(true);
    try {
      await operation();
      if (refresh) await load(dirty);
    } catch (error) { notify((error as Error).message, 'error'); }
    finally { setBusy(false); setConfirm(undefined); }
  }
  function clearFile() {
    if (fileInput.current) fileInput.current.value = '';
    setFile(undefined);
  }
  const exportConfig = actions.get('global:export');
  async function downloadConfig() {
    if (!exportConfig || exporting) return;
    setExporting(true);
    setTransferResult(undefined);
    try {
      const response = await consoleFetch(exportConfig.path, { credentials: 'same-origin', cache: 'no-store' });
      const filename = response.headers.get('content-disposition')?.match(/filename="([^"]+)"/i)?.[1];
      if (!response.ok || !filename || !response.headers.get('content-type')?.startsWith('application/json')) {
        throw new Error(t('导出配置失败'));
      }
      const url = URL.createObjectURL(await response.blob());
      const download = document.createElement('a');
      download.href = url;
      download.download = filename;
      download.click();
      window.setTimeout(() => URL.revokeObjectURL(url), 1000);
      setTransferResult({ message: t('已开始下载配置') });
    } catch (error) { setTransferResult({ message: (error as Error).message, error: true }); }
    finally { setExporting(false); }
  }
  const exportLink = exportConfig && <a className="btn" href={exportConfig.path} aria-disabled={exporting} aria-busy={exporting}
    onClick={event => {
      if (event.ctrlKey || event.metaKey || event.shiftKey || event.altKey) return;
      event.preventDefault();
      void downloadConfig();
    }}><Download />{t(exporting ? '正在导出…' : '导出配置')}</a>;
  return <div className="page-enter">
    <header className="page-header"><h1>{t('全局设置')}</h1></header>
    <form ref={globalForm} className="panel editor-group" onSubmit={event => {
      event.preventDefault();
      const form = Object.fromEntries(new FormData(event.currentTarget));
      if (busy || !actions.has('global:save')) return;
      void run(async () => {
        notify((await actionRequest(actions, 'global', 'save', {}, form)).msg);
        setBaseline(signature(data));
        await load();
      }, false);
    }}>
      <h2>{t('访问控制和配额')}</h2>
      <div className="form-grid">
        <SinglePicker field name="globalIpListPriority" label={t('名单优先级')} value={String(data.globalIpListPriority || 0)}
          options={[{ value: '0', label: t('黑名单优先') }, { value: '1', label: t('白名单优先') }]}
          disabled={busy} onChange={value => change('globalIpListPriority', value)} />
        {['globalMaxConn', 'globalRateLimit'].map((key, i) => <label className="field" key={key}>{t(i ? '速率上限（KB/s）' : '最大连接数')}
          <input name={key} min="0" type="number" disabled={busy} value={data[key] || 0} onChange={event => change(key, event.target.value)} />
        </label>)}
        {['globalBlackIpList', 'globalWhiteIpList'].map((key, i) => <label className="field full" key={key}>{t(i ? 'IP 白名单' : 'IP 黑名单')}
          <textarea name={key} disabled={busy} value={data[key] || ''} onChange={event => change(key, event.target.value)} rows={5} />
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
      {(data.geo?.Files || []).map((entry: AnyRecord) => <div className="geo-setting" key={entry.Name}>
        <div><strong>{entry.Name}</strong><span>{entry.Exists
          ? [entry.Version, entry.ModTime, `${entry.Size} B`].filter(Boolean).join(' · ')
          : t('文件缺失')}</span></div>
        <button className="btn" disabled={busy} onClick={() => setConfirm({ label: t('更新地理数据库'), message: entry.Name,
          run: async () => notify((await actionRequest(actions, 'global', 'update_geo', { name: entry.Name })).msg) })}>{t('更新')}</button>
      </div>)}
    </section>}
    {(actions.has('global:import') || exportConfig) && <section className="panel editor-group config-transfer">
      <h2>{t('导入和导出')}</h2>
      {actions.has('global:import') ? <form className="config-import" onSubmit={event => {
        event.preventDefault();
        if (!file || busy) return;
        setConfirm({ label: t('导入配置'), message: t('将从“{file}”添加配置条目。').replace('{file}', () => file.name), refresh: false,
          run: async () => {
            setTransferResult(undefined);
            try {
              const result = await actionRequest(actions, 'global', 'import', {}, { data: await file.text() });
              clearFile();
              setTransferResult({ message: result.msg });
            } catch (error) { setTransferResult({ message: (error as Error).message, error: true }); }
            finally { importFinished.current = true; }
          } });
      }}>
        <div className="file-selection">
          <label className="btn file-picker">
            <FileUp />{t('选择文件')}
            <input ref={fileInput} aria-label={t('配置文件')} type="file" accept=".json,application/json"
              disabled={busy} onChange={event => { setFile(event.target.files?.[0]); setTransferResult(undefined); }} />
          </label>
          <span className="file-name" role="status" title={file?.name}>{file?.name || t('未选择 JSON 文件')}</span>
          {file && <button type="button" className="icon-btn" aria-label={t('清除所选文件')} title={t('清除所选文件')}
            disabled={busy} onClick={() => { clearFile(); setTransferResult(undefined); fileInput.current?.focus(); }}><X /></button>}
        </div>
        <button ref={importButton} type="submit" className="btn primary" disabled={!file || busy}><Upload />{t(busy ? '处理中…' : '导入配置')}</button>
        {exportLink}
      </form> : exportLink}
      <div role="status">{transferResult && <p className={`transfer-feedback ${transferResult.error ? 'error' : ''}`}>
        {transferResult.error ? <AlertCircle /> : <CheckCircle2 />}{t(transferResult.message)}
      </p>}</div>
    </section>}
    {confirm && <ConfirmDialog title={confirm.label} message={confirm.message} danger={false} busy={busy} onCancel={() => setConfirm(undefined)}
      onConfirm={() => void run(confirm.run, confirm.refresh)} />}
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
