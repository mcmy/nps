import { useEffect, useState } from 'react';
import { actionRequest } from '../lib/api';
import { getLaunchCore, type LaunchCore } from '../lib/launch';
import type { Resource } from '../lib/resourceForms';
import { useI18n } from '../lib/i18n';
import type { ActionEntry, AnyRecord, Discovery } from '../lib/types';
import { Drawer } from './Overlay';
import { useLaunchContext } from './ResourceEditor';

type Notify = (message: string, type?: 'success' | 'error') => void;

export default function LaunchEditor({ discovery, resource, id, actions, notify, onClose }: {
  discovery: Discovery; resource: Resource; id: number; actions: Map<string, ActionEntry>; notify: Notify; onClose: () => void;
}) {
  const { t } = useI18n();
  const data = useLaunchContext(discovery, resource, id, notify);
  const [core, setCore] = useState<LaunchCore>();
  useEffect(() => {
    void getLaunchCore(discovery.app.web_base_url).then(setCore).catch(error => notify(error.message, 'error'));
  }, [discovery, notify]);

  return <Drawer title={t('连接命令')} subtitle={'#' + id} onClose={onClose}
    footer={<button className="btn" type="button" onClick={onClose}>{t('关闭')}</button>}>
    {data && core ? <LaunchForm key={id} core={core} data={data} save={async form => {
      const result = await actionRequest(actions, resource, 'save_launch', { id }, { form: JSON.stringify(form) });
      notify(result.msg);
    }} notify={notify} /> : <p role="status">{t('载入中')}</p>}
  </Drawer>;
}

const pathFields = [
  ['addr', '连接地址'], ['port', '端口'], ['path', '请求路径'], ['alpn', 'ALPN'],
  ['sni', 'SNI'], ['host', 'Host'], ['http', 'HTTP 版本（逗号分隔）'],
  ['subprotocol', 'WebSocket 子协议'], ['kinds', '传输方式（逗号分隔）'],
  ['tier', '层级'], ['weight', '权重'], ['count', '连接数'], ['dirs', '方向（bidi、up、down）'],
];
const accessFields = [['ip', '监听地址'], ['port', '端口'], ['target', '目标地址'], ['key', '访问密钥']];

function LaunchForm({ core, data, save, notify }: {
  core: LaunchCore; data: AnyRecord; save: (form: AnyRecord) => Promise<void>; notify: Notify;
}) {
  const { t } = useI18n();
  const [context] = useState(() => ({ ...data.launch_ctx, carriers: data.link_urls, primary: data.bridge_url, bin: data.npc_bin }));
  const [form, setForm] = useState(() => core.normalize(data.launch_ctx.form, context));
  const [tab, setTab] = useState<'one' | 'multi' | 'jsonc' | 'base64'>('one');
  const [saving, setSaving] = useState(false);
  const output = core.outputs(form, context);
  const errors = core.validate(form, context);
  const change = (key: string, value: string | boolean) => setForm(previous => ({ ...previous, [key]: value }));
  const update = (key: 'paths' | 'access', index: number, fields: AnyRecord) =>
    setForm(previous => ({ ...previous, [key]: previous[key].map((entry: AnyRecord, i: number) => i === index ? { ...entry, ...fields } : entry) }));
  const remove = (key: 'paths' | 'access', index: number) =>
    setForm(previous => ({ ...previous, [key]: previous[key].filter((_: AnyRecord, i: number) => i !== index) }));
  const move = (key: 'paths' | 'access', index: number, direction: number) =>
    setForm(previous => {
      const entries = [...previous[key]];
      [entries[index + direction], entries[index]] = [entries[index], entries[index + direction]];
      return { ...previous, [key]: entries };
    });
  const entryActions = (key: 'paths' | 'access', index: number) => <div className="row-actions">
    <button className="btn" type="button" disabled={!index} onClick={() => move(key, index, -1)}>{t('上移')}</button>
    <button className="btn" type="button" disabled={index === form[key].length - 1} onClick={() => move(key, index, 1)}>{t('下移')}</button>
    <button className="btn danger" type="button" disabled={key === 'paths' && form.paths.length === 1} onClick={() => remove(key, index)}>{t('删除')}</button>
  </div>;

  async function copy(text: string) {
    try { await navigator.clipboard.writeText(text); notify(t('已复制')); }
    catch (error) { notify((error as Error).message, 'error'); }
  }

  return <div className="launch-editor">
    <div className="form-grid">
      <Select label={t('运行方式')} name="run" value={form.run} choices={['temp', 'service', 'docker']} change={value => change('run', value)} />
      <Select label={t('运行平台')} name="os" value={form.os} choices={['linux', 'macos', 'cmd', 'powershell']} change={value => change('os', value)} />
      {form.run === 'docker' ? <Text label={t('Docker 镜像')} name="dockerImage" value={form.dockerImage} placeholder={core.NPC_IMAGE} change={value => change('dockerImage', value)} /> :
        <Select label={t('程序路径')} name="bin" value={form.bin} choices={['dot', 'plain', 'custom']} change={value => change('bin', value)} />}
      {form.run !== 'docker' && form.bin === 'custom' && <Text label={t('自定义路径')} value={form.binPath} change={value => change('binPath', value)} />}
      <Select label={t('连接模式')} value={form.pipes} choices={['single', 'multi']} change={value => change('pipes', value)} />
      <Select label={t('上行调度')} value={form.scheduler} choices={core.SCHEDULERS} change={value => change('scheduler', value)} />
      <label className="field"><span><input type="checkbox" checked={form.named} onChange={event => change('named', event.target.checked)} /> {t('命名连接')}</span></label>
      {form.named && <Text label={t('连接名称')} value={form.name} change={value => change('name', value)} />}
    </div>
    <h3>{t('连接路径')}</h3>
    {form.paths.map((path: AnyRecord, index: number) => <details className="editor-group" key={index} open={index === 0}>
      <summary>{index + 1} · {path.carrier}</summary>
      <div className="form-grid">
        <Select label={t('传输协议')} value={path.carrier} choices={core.CARRIERS} change={value => update('paths', index, { carrier: value })} />
        {pathFields.map(([key, label]) => <Text key={key} label={t(label)} value={path[key]} change={value => update('paths', index, { [key]: value })} />)}
        <label className="field"><span><input type="checkbox" checked={!!path.standby} onChange={event => update('paths', index, { standby: event.target.checked })} /> {t('备用路径')}</span></label>
      </div>{entryActions('paths', index)}
    </details>)}
    <button type="button" className="btn" onClick={() => setForm(previous => ({ ...previous, paths: [...previous.paths, core.newPath(context._primary)] }))}>{t('新增路径')}</button>
    <h3>{t('本地访问')}</h3>
    {form.access.map((access: AnyRecord, index: number) => <details className="editor-group" key={index} open>
      <summary>{index + 1} · {access.type}</summary>
      <div className="form-grid">
        <Select label={t('访问协议')} value={access.type} choices={['tcp', 'udp', 'tcp_udp', 'mixed', 'socks5', 'http', ...(form.os === 'linux' ? ['transparent'] : [])]}
          change={value => update('access', index, { type: value, target: '', auth: [] })} />
        {accessFields.filter(([key]) => key !== 'key' || context.kind !== 'tunnel').map(([key, label]) =>
          <Text key={key} label={t(label)} value={access[key]} change={value => update('access', index, { [key]: value })} />)}
        <Select label={t('中继方式')} value={access.mode} choices={context.noRelay && access.mode !== 'relay' ? ['auto', 'direct'] : ['auto', 'direct', 'relay']}
          change={value => update('access', index, { mode: value })} />
        {(context.kind !== 'tunnel' || context.localProxy) && <label className="field"><span>
          <input type="checkbox" checked={!!access.local_proxy} onChange={event => update('access', index, { local_proxy: event.target.checked })} /> {t('由服务端连接目标')}
        </span></label>}
        {['mixed', 'socks5', 'http'].includes(access.type) && <label className="field full">{t('代理账号（每行用户名:密码）')}
          <textarea defaultValue={(access.auth || []).map((account: AnyRecord) => account.user + ':' + account.pass).join('\n')}
            onChange={event => update('access', index, { auth: event.target.value.split('\n').filter(Boolean).map(line => {
              const colon = line.indexOf(':');
              return colon < 0 ? { user: line, pass: '' } : { user: line.slice(0, colon), pass: line.slice(colon + 1) };
            }) })} />
        </label>}
      </div>{entryActions('access', index)}
    </details>)}
    <button type="button" className="btn" onClick={() => setForm(previous => ({ ...previous, access: [...previous.access, core.newAccess(context)] }))}>{t('新增本地访问')}</button>
    {!context.visitorKey && form.access.length > 0 && <label className="field"><span><input type="checkbox" checked={form.asClient}
      onChange={event => change('asClient', event.target.checked)} /> {t('同时作为普通客户端')}</span></label>}
    <div className="editor-group">
      <h3>{t('生成结果')}</h3>
      {errors.length > 0 && <ul role="alert">{errors.map(({ at, id }, index) => <li key={index}>{at} · {id}</li>)}</ul>}
      <p>{t('生成命令包含密钥，请妥善保管。')}</p>
      {[output.link, ...output.access].map((link, index) => <div className="row-actions" key={index}>
        <input aria-label={t(index ? '访问链接' : '连接链接')} readOnly value={link} />
        <button className="btn" onClick={() => void copy(link)}>{t('复制')}</button>
      </div>)}
      <div className="row-actions">{(['one', 'multi', 'jsonc', 'base64'] as const).map((kind, index) =>
        <button className={`btn ${tab === kind ? 'primary' : ''}`} aria-pressed={tab === kind} key={kind}
          onClick={() => setTab(kind)}>{[t('单行'), t('多行'), 'JSONC', 'Base64'][index]}</button>)}</div>
      <pre className="console-output" data-output={tab}>{output[tab]}</pre>
      <div className="row-actions">
        <button className="btn" type="button" onClick={() => void copy(output[tab])}>{t('复制')}</button>
        <button className="btn" type="button" onClick={() => setForm(core.defaultForm(context))}>{t('恢复默认')}</button>
        <button className="btn primary" type="button" disabled={saving || errors.length > 0} onClick={async () => {
          setSaving(true);
          try { await save(form); } catch (error) { notify((error as Error).message, 'error'); }
          finally { setSaving(false); }
        }}>{t('保存')}</button>
      </div>
    </div>
  </div>;
}

function Select({ label, name, value, choices, change }: { label: string; name?: string; value: string; choices: string[]; change: (value: string) => void }) {
  return <label className="field">{label}<select name={name} value={value} onChange={event => change(event.target.value)}>
    {choices.map(choice => <option key={choice} value={choice}>{choice || '\u2014'}</option>)}
  </select></label>;
}

function Text({ label, name, value, placeholder, change }: { label: string; name?: string; value: string; placeholder?: string; change: (value: string) => void }) {
  return <label className="field">{label}<input name={name} value={value || ''} placeholder={placeholder} onChange={event => change(event.target.value)} /></label>;
}
