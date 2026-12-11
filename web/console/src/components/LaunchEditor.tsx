import { useEffect, useState } from 'react';
import { actionRequest } from '../lib/api';
import { useDraft, useSaveShortcut, canDiscardDraft } from '../lib/draft';
import { copyText } from '../lib/clipboard';
import { getLaunchCore, type LaunchCore } from '../lib/launch';
import type { Resource } from '../lib/resourceForms';
import { useI18n } from '../lib/i18n';
import type { ActionEntry, AnyRecord, Discovery } from '../lib/types';
import { Drawer } from './Overlay';
import { useLaunchContext } from './ResourceEditor';
import SinglePicker from './SinglePicker';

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

  return <Drawer title={t('连接命令')} subtitle={'#' + id} onClose={onClose} canDismiss={canDiscardDraft}
    footer={<button className="btn" type="button" onClick={() => { if (canDiscardDraft()) onClose(); }}>{t('关闭')}</button>}>
    {data && core ? <LaunchForm key={id} core={core} data={data} save={actions.has(resource + ':save_launch') ? async form => {
      const result = await actionRequest(actions, resource, 'save_launch', { id }, { form: JSON.stringify(form) });
      notify(result.msg);
    } : undefined} notify={notify} /> : <p role="status">{t('载入中')}</p>}
  </Drawer>;
}

export function LaunchSummary({ discovery, resource, id, notify, onEdit }: {
  discovery: Discovery; resource: Resource; id: number; notify: Notify; onEdit: () => void;
}) {
  const { t } = useI18n();
  const [open, setOpen] = useState(false);
  return <details className="editor-group" onToggle={event => { if (event.currentTarget.open) setOpen(true); }}>
    <summary>{t('连接命令')}</summary>
    {open && <LaunchSummaryOutput discovery={discovery} resource={resource} id={id} notify={notify} onEdit={onEdit} />}
  </details>;
}

function LaunchSummaryOutput({ discovery, resource, id, notify, onEdit }: {
  discovery: Discovery; resource: Resource; id: number; notify: Notify; onEdit: () => void;
}) {
  const { t } = useI18n();
  const data = useLaunchContext(discovery, resource, id, notify);
  const [core, setCore] = useState<LaunchCore>();
  useEffect(() => {
    void getLaunchCore(discovery.app.web_base_url).then(setCore).catch(error => notify(error.message, 'error'));
  }, [discovery.app.web_base_url, notify]);

  if (!data || !core) return <p role="status">{t('载入中')}</p>;
  const context = { ...data.launch_ctx, carriers: data.link_urls, primary: data.bridge_url, bin: data.npc_bin };
  const command = core.outputs(core.normalize(data.launch_ctx.form, context), context).one;
  return <>
    <p>{t('生成命令包含密钥，请妥善保管。')}</p>
    <pre className="console-output">{command}</pre>
    <div className="row-actions">
      <button type="button" className="btn" onClick={() => void copyText(command)
        .then(() => notify(t('已复制'))).catch(error => notify(error.message, 'error'))}>{t('复制命令')}</button>
      <button type="button" className="btn" onClick={onEdit}>{t('编辑命令')}</button>
    </div>
  </>;
}

const directionLabels = { '': '双向', up: '仅上行', down: '仅下行' };
const validationMessages: Record<string, string> = {
  'lg-err-image': '请输入有效的 Docker 镜像名',
  'lg-err-addr': '服务端没有此传输协议的默认地址，请填写地址和端口。',
  'lg-err-host': '地址只填域名或 IP，端口和路径请填在各自的输入框里。',
  'lg-err-port': '端口必须是 1–65535。',
  'lg-err-number': '必须是整数。',
  'lg-err-count': '必须是不小于 1 的整数。',
  'lg-err-http': '所选传输协议不支持此 HTTP 版本。',
  'lg-err-kinds': '所选协议不支持此 HTTP 传输方式。',
  'lg-err-dirs': '方向必须为 bidi、up、down 或其逗号分隔组合。',
  'lg-err-norelay': '此隧道禁止中继。',
  'lg-err-key': '必须填写访问密钥。',
  'lg-err-target': '隧道没有默认目标，必须填写目标。',
  'lg-err-user': '用户名不能为空，也不能含冒号。',
  'lg-err-dup-port': '本地端口重复。',
};

function LaunchForm({ core, data, save, notify }: {
  core: LaunchCore; data: AnyRecord; save?: (form: AnyRecord) => Promise<void>; notify: Notify;
}) {
  const { t } = useI18n();
  const [context] = useState(() => ({ ...data.launch_ctx, carriers: data.link_urls, primary: data.bridge_url, bin: data.npc_bin }));
  const [form, setForm] = useState(() => core.normalize(data.launch_ctx.form, context));
  const [baseline, setBaseline] = useState(() => JSON.stringify(form));
  const [tab, setTab] = useState<'one' | 'multi' | 'jsonc' | 'base64'>('one');
  const [saving, setSaving] = useState(false);
  const output = core.outputs(form, context);
  const errors = core.validate(form, context);
  useDraft(!!save && JSON.stringify(form) !== baseline, saving);
  async function saveForm() {
    if (!save || saving || errors.length) return;
    setSaving(true);
    try {
      await save(form);
      setBaseline(JSON.stringify(form));
    } catch (error) { notify((error as Error).message, 'error'); }
    finally { setSaving(false); }
  }
  useSaveShortcut(() => void saveForm(), !!save && !saving);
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
    try { await copyText(text); notify(t('已复制')); }
    catch (error) { notify((error as Error).message, 'error'); }
  }

  return <fieldset className="editor-fields launch-editor" disabled={saving} aria-busy={saving}>
    <div className="form-grid">
      <Select label={t('运行方式')} name="run" value={form.run} choices={['temp', 'service', 'docker']} change={value => change('run', value)} />
      <Select label={t('运行平台')} name="os" value={form.os} choices={['linux', 'macos', 'cmd', 'powershell']} change={value => setForm(previous => ({
        ...previous, os: value, access: previous.access.map((entry: AnyRecord) =>
          value !== 'linux' && entry.type === 'transparent' ? { ...entry, type: 'mixed' } : entry),
      }))} />
      {form.run === 'docker' ? <Text label={t('Docker 镜像')} name="dockerImage" value={form.dockerImage} placeholder={core.NPC_IMAGE} change={value => change('dockerImage', value)} /> :
        <Select label={t('程序路径')} name="bin" value={form.bin} choices={['plain', 'dot', 'custom']} labels={{ plain: 'npc', dot: form.os === 'cmd' || form.os === 'powershell' ? '.\\npc.exe' : './npc', custom: t('自定义路径') }} change={value => change('bin', value)} />}
      {form.run !== 'docker' && form.bin === 'custom' && <Text label={t('自定义路径')} value={form.binPath} change={value => change('binPath', value)} />}
      <Select label={t('连接模式')} value={form.pipes} choices={['single', 'multi']} change={value => change('pipes', value)} />
      <Select label={t('上行调度')} value={form.scheduler} choices={core.SCHEDULERS} change={value => change('scheduler', value)} />
      <label className="field"><span><input type="checkbox" checked={form.named} onChange={event => change('named', event.target.checked)} /> {t('命名连接')}</span></label>
      {form.named && <Text label={t('连接名称')} value={form.name} change={value => change('name', value)} />}
    </div>
    <h3>{t('连接路径')}</h3>
    {form.paths.map((path: AnyRecord, index: number) => {
      const network = context._def[path.carrier] || {};
      const carriers = core.CARRIERS.filter(carrier => context._def[carrier]).concat(core.CARRIERS.filter(carrier => !context._def[carrier]));
      const carrierLabels = Object.fromEntries(carriers.filter(carrier => !context._def[carrier]).map(carrier => [carrier, `${carrier} · ${t('需提供连接地址')}`]));
      const http = core.isHTTP(path.carrier);
      const bidi = ['http', 'https'].includes(path.carrier);
      const editPath = (key: string, value: string) => update('paths', index, { [key]: value });
      return <details className="editor-group" key={index} open={index === 0}>
      <summary>{index + 1} · {path.carrier}</summary>
      <div className="form-grid">
        <Select name="carrier" label={t('传输协议')} value={path.carrier} choices={carriers} labels={carrierLabels} change={value => update('paths', index, {
          carrier: value,
          ...(value === 'http' || value === 'https' ? { dirs: '' } : {}),
        })} />
        <Text label={t('连接地址')} value={path.addr} placeholder={network.host} change={value => editPath('addr', value)} />
        <Text label={t('端口')} value={path.port} placeholder={network.port} change={value => editPath('port', value)} />
        {(http || path.carrier === 'auto') && <Text label={t('请求路径')} value={path.path}
          placeholder={network.path || (path.carrier === 'auto' ? '' : '/ws')} change={value => editPath('path', value)} />}
        {core.usesALPN(path.carrier) && <Text label="ALPN" value={path.alpn} placeholder={network.alpn} change={value => editPath('alpn', value)} />}
        <Text label="SNI" value={path.sni} change={value => editPath('sni', value)} />
        <Text label="Host" value={path.host} change={value => editPath('host', value)} />
        {http && <>
          <OrderedChoices label={t('HTTP 版本')} options={core.httpOptions(path.carrier)} selected={core.list(path.http)} onChange={value => editPath('http', value)} />
          <Text label={t('WebSocket 子协议')} value={path.subprotocol} placeholder={core.effective(path, context).subprotocol} change={value => editPath('subprotocol', value)} />
          <OrderedChoices label={t('HTTP 传输方式')} options={core.kindOptions(path.carrier)} selected={core.list(path.kinds)} onChange={value => editPath('kinds', value)} />
        </>}
        {form.paths.length > 1 && <Text label={t('层级')} value={path.tier} placeholder="0" change={value => editPath('tier', value)} />}
        <Text label={t('权重')} value={path.weight} placeholder="0" change={value => editPath('weight', value)} />
        <Text label={t('连接数')} value={path.count} placeholder="1" change={value => editPath('count', value)} />
        <Select name="dirs" label={t('方向')} value={bidi ? '' : path.dirs} choices={bidi ? [''] : Object.keys(directionLabels)}
          labels={Object.fromEntries(Object.entries(directionLabels).map(([key, label]) => [key, t(label)]))}
          change={value => editPath('dirs', value)} />
        <label className="field"><span><input type="checkbox" checked={!!path.standby} onChange={event => update('paths', index, { standby: event.target.checked })} /> {t('备用路径')}</span></label>
      </div>{entryActions('paths', index)}
    </details>;
    })}
    <button type="button" className="btn" onClick={() => setForm(previous => ({ ...previous, paths: [...previous.paths, core.newPath(context._primary)] }))}>{t('新增路径')}</button>
    <h3>{t('本地访问')}</h3>
    {context.visitorKey && <p>{t('当前使用访客密钥，仅生成访问连接。')}</p>}
    {form.access.map((access: AnyRecord, index: number) => {
      const account = core.accountType(access.type);
      const updateAccess = (key: string, value: unknown) => update('access', index, { [key]: value });
      const auth: AnyRecord[] = access.auth || [];
      return <details className="editor-group" key={index} open>
      <summary>{index + 1} · {access.type}</summary>
      <div className="form-grid">
        <Select name="access_type" label={t('访问协议')} value={access.type} choices={['tcp', 'udp', 'tcp_udp', 'mixed', 'socks5', 'http', ...(form.os === 'linux' ? ['transparent'] : [])]}
          change={value => update('access', index, { type: value, ...(core.proxyType(value) ? { target: '' } : {}), ...(core.accountType(value) ? {} : { auth: [] }) })} />
        <Text label={t('监听地址')} value={access.ip} placeholder="127.0.0.1" change={value => updateAccess('ip', value)} />
        <Text label={t('端口')} value={access.port} change={value => updateAccess('port', value)} />
        {context.kind !== 'tunnel' && <Text label={t('访问密钥')} value={access.key} change={value => updateAccess('key', value)} />}
        {!core.proxyType(access.type) && <Text label={t('目标地址')} value={access.target} placeholder={context.defaultTarget} change={value => updateAccess('target', value)} />}
        <Select label={t('中继方式')} value={access.mode} choices={context.noRelay && access.mode !== 'relay' ? ['auto', 'direct'] : ['auto', 'direct', 'relay']}
          change={value => update('access', index, { mode: value })} />
        {(context.kind !== 'tunnel' || context.localProxy) && <label className="field"><span>
          <input type="checkbox" checked={!!access.local_proxy} onChange={event => update('access', index, { local_proxy: event.target.checked })} /> {t('由服务端连接目标')}
        </span></label>}
        {account && <fieldset className="field full"><legend>{t('代理账号')}</legend>
          {auth.map((user, accountIndex) => <div className="row-actions" key={accountIndex}>
            <Text label={t('用户名')} value={user.user} change={value => updateAccess('auth', auth.map((entry, i) => i === accountIndex ? { ...entry, user: value } : entry))} />
            <Text label={t('密码')} value={user.pass} change={value => updateAccess('auth', auth.map((entry, i) => i === accountIndex ? { ...entry, pass: value } : entry))} />
            <button className="btn danger" type="button" onClick={() => updateAccess('auth', auth.filter((_, i) => i !== accountIndex))}>{t('删除')}</button>
          </div>)}
          <button className="btn" type="button" onClick={() => updateAccess('auth', [...auth, { user: '', pass: '' }])}>{t('添加代理账号')}</button>
        </fieldset>}
      </div>{entryActions('access', index)}
      {account && !auth.some(user => user.user?.trim()) && !['127.0.0.1', '::1'].includes(core.listenIP(access)) &&
        <p role="status">{t('代理监听非回环地址，尚未配置代理账号。')}</p>}
      {access.type === 'transparent' && <p>{t('透明代理需要在 Linux 上将流量重定向到本地监听端口。')} <code>iptables -t nat -A OUTPUT -p tcp -d 10.0.0.0/8 -j REDIRECT --to-ports {access.port}</code></p>}
    </details>;
    })}
    <button type="button" className="btn" onClick={() => setForm(previous => ({ ...previous, access: [...previous.access, core.newAccess(context)] }))}>{t('新增本地访问')}</button>
    {!context.visitorKey && form.access.length > 0 && <label className="field"><span><input type="checkbox" checked={form.asClient}
      onChange={event => change('asClient', event.target.checked)} /> {t('同时作为普通客户端')}</span></label>}
    <div className="editor-group">
      <h3>{t('生成结果')}</h3>
      {errors.length > 0 && <ul role="alert">{errors.map(({ at, id }, index) =>
        <li key={index}><code>{at}</code> · {t(validationMessages[id] ?? id)}</li>)}</ul>}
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
        {save && <button className="btn primary" type="button" disabled={saving || errors.length > 0}
          onClick={() => void saveForm()}>{t(saving ? '保存中…' : '保存')}</button>}
      </div>
    </div>
  </fieldset>;
}

function Select({ label, name, value, choices, labels = {}, change }: { label: string; name?: string; value: string; choices: string[]; labels?: Record<string, string>; change: (value: string) => void }) {
  return <SinglePicker field label={label} name={name} value={value} onChange={change}
    options={(choices.includes(value) ? choices : [...choices, value]).map(choice => ({ value: choice, label: labels[choice] || choice || '—' }))} />;
}

function OrderedChoices({ label, options, selected, onChange }: { label: string; options: string[]; selected: string[]; onChange: (values: string) => void }) {
  return <fieldset className="field full">
    <legend>{label}</legend>
    <div className="row-actions">{[...new Set([...options, ...selected])].map(value => <label key={value}>
      <input type="checkbox" checked={selected.includes(value)} onChange={event =>
        onChange((event.target.checked ? [...selected, value] : selected.filter(entry => entry !== value)).join(','))} /> {value}
    </label>)}</div>
    {!!selected.length && <output>{selected.join(' → ')}</output>}
  </fieldset>;
}

function Text({ label, name, value, placeholder, change }: { label: string; name?: string; value: string; placeholder?: string; change: (value: string) => void }) {
  return <label className="field">{label}<input name={name} value={value || ''} placeholder={placeholder} onChange={event => change(event.target.value)} /></label>;
}
