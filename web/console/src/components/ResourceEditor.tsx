import { useEffect, useState, type FormEvent } from 'react';
import { actionRequest, pageData } from '../lib/api';
import { fieldValue, resourceFields, visibleField, type Field, type Resource } from '../lib/resourceForms';
import { useI18n } from '../lib/i18n';
import type { ActionEntry, AnyRecord, Discovery } from '../lib/types';
import RouteFields, { RoutePreview } from './RouteFields';
import { Drawer } from './Overlay';

export type ResourceTool = { kind: 'create' | 'edit' | 'launch' | 'routes'; id?: number; mode?: string; clientID?: string };

type Props = {
  tool: ResourceTool;
  resource: Resource;
  actions: Map<string, ActionEntry>;
  discovery: Discovery;
  notify: (message: string, type?: 'success' | 'error') => void;
  onClose: () => void;
  onSaved: (id: number, added: boolean, mode: string) => void;
};

export default function ResourceEditor({ tool, resource, actions, discovery, notify, onClose, onSaved }: Props) {
  const { t } = useI18n();
  const [values, setValues] = useState<Record<string, string> | null>(null);
  const [clients, setClients] = useState<AnyRecord[]>([]);
  const [busy, setBusy] = useState(false);
  const [advanced, setAdvanced] = useState(false);
  const [samples, setSamples] = useState('/');
  const [preview, setPreview] = useState<AnyRecord | null>(null);
  const [copying, setCopying] = useState(false);
  const editing = tool.kind === 'edit' && !copying;
  const fields = resourceFields[resource];

  useEffect(() => {
    let cancelled = false;
    async function load() {
      let raw: AnyRecord = {};
      if (tool.id) raw = await actionRequest(actions, resource, 'read', { id: tool.id });
      const next = Object.fromEntries(fields.map(field => [field.key, fieldValue(field, resource, raw, !!tool.id)]));
      if (tool.kind === 'create' && tool.mode) next.type = tool.mode;
      next.client_id = String(raw.Client?.Id ?? (tool.clientID || discovery.session.client_id || ''));
      if (resource !== 'clients') {
        const result = await actionRequest(actions, 'clients', 'list', {}, { offset: 0, limit: 0 });
        if (cancelled) return;
        setClients(result.rows || []);
        if (!next.client_id && result.rows?.length === 1) next.client_id = String(result.rows[0].Id);
      }
      if (!cancelled) setValues(next);
    }
    void load().catch(error => { if (!cancelled) notify(error.message, 'error'); });
    return () => { cancelled = true; };
  }, [actions, discovery, fields, notify, resource, tool]);

  const set = (key: string, value: string) => setValues(previous => ({ ...previous, [key]: value }));

  async function submit(event: FormEvent) {
    event.preventDefault();
    if (!values) return;
    setBusy(true);
    try {
      const body = { ...values };
      if (resource === 'clients') delete body.client_id;
      if (copying && resource === 'tunnels') body.port = '0';
      if (!editing) delete body.flow_reset;
      const result = await actionRequest(actions, resource, editing ? 'update' : 'create', editing ? { id: tool.id } : {}, body);
      notify(result.warn || result.msg || t('修改已保存'), result.warn ? 'error' : 'success');
      onSaved(result.id || tool.id, !editing, body.type);
    } catch (error) { notify((error as Error).message, 'error'); }
    finally { setBusy(false); }
  }

  async function previewHost() {
    setBusy(true);
    try {
      const result = await actionRequest(actions, 'hosts', 'preview', editing ? { id: tool.id } : {}, { ...values, samples });
      setPreview(result);
    } catch (error) { notify((error as Error).message, 'error'); }
    finally { setBusy(false); }
  }

  async function reuseCertificate() {
    setBusy(true);
    try {
      const result = await actionRequest(actions, 'hosts', 'cert_suggestion', { host: values?.host, exclude_id: tool.id, client_id: values?.client_id });
      setValues(current => ({ ...current, cert_file: result.cert_file || result.cert || '', key_file: result.key_file || result.key || '' }));
      notify(t('证书已填入表单'));
    } catch (error) { notify((error as Error).message, 'error'); }
    finally { setBusy(false); }
  }

  const groups = new Map<string, Field[]>();
  for (const field of fields) {
    if (resource === 'hosts' && ['location', 'path_rewrite'].includes(field.key)) continue;
    if (!visibleField(field, discovery, editing, values?.type || '')) continue;
    const group = field.group || '基础';
    groups.set(group, [...(groups.get(group) || []), field]);
  }
  const renderField = (field: Field) => {
    const name = field.key;
    const value = values?.[name] ?? '';
    const options = field.options && (field.options.includes(value) ? field.options : [...field.options, value]);
    return <label key={name} className={`field ${field.area ? 'full' : ''}`}>{t(field.label)}
      {options ? <select name={name} value={value} onChange={event => set(name, event.target.value)}>
        {options.map(option => <option value={option} key={option}>{option === '' ? t('默认') : option}</option>)}
      </select> : field.area ? <textarea name={name} value={value} rows={3} onChange={event => set(name, event.target.value)} />
        : <input name={name} required={field.required} value={value} type={field.secret ? 'password' : field.numeric ? 'number' : name === 'time_limit' ? 'datetime-local' : 'text'}
          onChange={event => set(name, event.target.value)} />}
      {name === 'register_key' && <div className="row-actions">
        <button type="button" className="btn" onClick={() => set(name, Array.from(crypto.getRandomValues(new Uint8Array(16)), byte => byte.toString(16).padStart(2, '0')).join(''))}>{t('生成密钥')}</button>
        {value && <a className="btn" href={discovery.app.web_base_url + '/?key=' + encodeURIComponent(value) + '#/ip-register'} target="_blank" rel="noreferrer">{t('登记链接')}</a>}
      </div>}
    </label>;
  };

  return <Drawer title={t(editing ? '编辑' : '新增')} subtitle={tool.id ? '#' + tool.id : undefined} onClose={onClose} footer={
    <><button className="btn" type="button" onClick={onClose}>{t('关闭')}</button>
      {editing && resource !== 'clients' && actions.has(resource + ':create') &&
        <button className="btn" type="button" onClick={() => setCopying(true)}>{t('复制为新资源')}</button>}
      <button className="btn primary" form="resource-editor" type="submit" disabled={busy || !values}>{t('保存')}</button></>
  }>
    {!values ? <p role="status">{t('载入中')}</p> : <form id="resource-editor" onSubmit={submit}>
      {resource !== 'clients' && <label className="field">{t('客户端 ID')}
        <select name="client_id" value={values.client_id} required onChange={event => set('client_id', event.target.value)}>
          <option value="">{t('请选择客户端')}</option>
          {clients.map(client => <option value={client.Id} key={client.Id}>{client.Id} · {client.Remark || client.WebUserName}</option>)}
        </select>
      </label>}
      <button className="btn advanced-toggle" type="button" onClick={() => setAdvanced(value => !value)}>{t(advanced ? '收起高级设置' : '展开高级设置')}</button>
      {[...groups].map(([name, entries]) => name === '基础' ? <div className="form-grid" key={name}>{entries.map(renderField)}</div> :
        <details className="editor-group" open={advanced} key={name}><summary>{t(name)}</summary><div className="form-grid">{name === '路由' && <RouteFields location={values.location} rewrite={values.path_rewrite} change={set} />}{entries.map(renderField)}</div></details>)}
      {resource === 'hosts' && <section className="editor-group">
        <label className="field">{t('预览路径')}<textarea value={samples} onChange={event => setSamples(event.target.value)} rows={2} /></label>
        <div className="page-actions">
          <button type="button" className="btn" disabled={busy} onClick={() => void previewHost()}>{t('预览路由')}</button>
          <button type="button" className="btn" disabled={busy || !values.host} onClick={() => void reuseCertificate()}>{t('复用证书')}</button>
        </div>
        {preview && <RoutePreview preview={preview} />}
      </section>}
    </form>}
  </Drawer>;
}

export function useLaunchContext(discovery: Discovery, resource: Resource, id: number, notify: Props['notify']) {
  const [data, setData] = useState<AnyRecord>();
  useEffect(() => {
    let mounted = true;
    void pageData(discovery, resource === 'clients' ? 'client/launch' : 'index/launch', { id: String(id) })
      .then(value => { if (mounted) setData(value); })
      .catch(error => { if (mounted) notify(error.message, 'error'); });
    return () => { mounted = false; };
  }, [discovery, resource, id, notify]);
  return data;
}
