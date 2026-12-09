import { ChevronDown, ChevronUp, KeyRound } from 'lucide-react';
import { useCallback, useEffect, useId, useRef, useState, type FormEvent, type MouseEvent } from 'react';
import { flushSync } from 'react-dom';
import { actionRequest, pageData } from '../lib/api';
import { useDraft, useSaveShortcut } from '../lib/draft';
import { copyText } from '../lib/clipboard';
import { fieldOptionLabel, fieldValue, resourceFields, visibleField, type Field, type Resource } from '../lib/resourceForms';
import { proxyMode, tunnelModeDetails } from '../lib/resources';
import { useI18n } from '../lib/i18n';
import type { ActionEntry, AnyRecord, Discovery } from '../lib/types';
import RouteFields, { RoutePreview } from './RouteFields';
import { Drawer } from './Overlay';
import ClientPicker from './ClientPicker';
import SinglePicker from './SinglePicker';

export type ResourceTool = { kind: 'create' | 'edit' | 'launch' | 'routes'; id?: number; mode?: string; clientID?: string; host?: string; scheme?: string; location?: string };

type Props = {
  tool: ResourceTool;
  resource: Resource;
  actions: Map<string, ActionEntry>;
  discovery: Discovery;
  notify: (message: string, type?: 'success' | 'error') => void;
  onClose: () => void;
  onSaved: () => void;
};

export default function ResourceEditor({ tool, resource, actions, discovery, notify, onClose, onSaved }: Props) {
  const { t } = useI18n();
  const formID = useId();
  const formRef = useRef<HTMLFormElement>(null);
  const pending = useRef(false);
  const [baseline, setBaseline] = useState('');
  const [warning, setWarning] = useState('');
  const [fieldError, setFieldError] = useState<{ name: string; message: string }>();
  const [expandAll, setExpandAll] = useState(false);
  const [values, setValues] = useState<Record<string, string> | null>(null);
  const [currentClient, setCurrentClient] = useState<AnyRecord>();
  const [expiry, setExpiry] = useState({ local: '', instant: '' });
  const [busy, setBusy] = useState(false);
  const [group, setGroup] = useState('基础');
  const [samples, setSamples] = useState('');
  const [preview, setPreview] = useState<AnyRecord | null>(null);
  const [suggestion, setSuggestion] = useState<AnyRecord>();
  const [savedID, setSavedID] = useState(0);
  const [copying, setCopying] = useState(false);
  const dirty = !!values && !savedID && !warning && (copying || JSON.stringify(values) !== baseline);
  const canDismiss = useDraft(dirty, busy && !warning && !savedID);
  const editing = tool.kind === 'edit' && !copying;
  const tls = resource === 'hosts' && values?.scheme !== 'http';
  const certificate = tls && values?.https_mode !== 'passthrough';
  const suggestionHost = certificate && values?.cert_mode !== 'auto' ? values?.host.trim() : '';
  const fields = resourceFields[resource];
  const supportedModes = fields.find(field => field.key === 'type')?.options?.filter(mode => {
    if (mode === 'clientlink') return discovery.session.is_admin;
    return mode !== 'tcpTrans' || discovery.features.transparent_tcp;
  });
  const unsupportedMode = !!values && !!supportedModes && !supportedModes.includes(values.type);

  useSaveShortcut(() => formRef.current?.requestSubmit(), !!values && !busy && !savedID && !warning && !unsupportedMode);

  useEffect(() => {
    let cancelled = false;
    async function load() {
      let raw: AnyRecord = {};
      if (tool.id) raw = await actionRequest(actions, resource, 'read', { id: tool.id });
      const next = Object.fromEntries(fields.map(field => [field.key, fieldValue(field, resource, raw, !!tool.id)]));
      if (tool.kind === 'edit' && resource === 'tunnels') next.type = proxyMode(next.type, next.enable_http === '1', next.enable_socks5 === '1');
      if (tool.kind === 'create' && tool.mode) next.type = tool.mode;
      if (tool.kind === 'create' && resource === 'tunnels' && discovery.features.allow_multi_ip) next.server_ip = '0.0.0.0';
      if (tool.host) next.host = tool.host;
      if (tool.scheme) next.scheme = tool.scheme;
      if (tool.location) next.location = tool.location;
      next.https_mode = next.https_just_proxy === '1' ? 'passthrough' : next.tls_offload === '1' ? 'offload' : 'proxy';
      next.cert_mode = next.auto_ssl === '1' ? 'auto' : next.cert_file || next.key_file ? 'upload' : 'default';
      next.client_id = String(raw.Client?.Id ?? (tool.clientID || discovery.session.client_id || ''));
      if (!cancelled) {
        setCurrentClient(raw.Client);
        setExpiry({ local: next.time_limit, instant: next.time_limit ? raw.Flow?.TimeLimit || '' : '' });
        setBaseline(JSON.stringify(next));
        setValues(next);
      }
    }
    void load().catch(error => { if (!cancelled) notify(error.message, 'error'); });
    return () => { cancelled = true; };
  }, [actions, discovery, fields, notify, resource, tool]);

  const set = (key: string, value: string) => {
    setFieldError(previous => previous?.name === key ? undefined : previous);
    setValues(previous => ({ ...previous, [key]: value }));
  };
  const selectedID = values?.client_id;

  const previewHost = useCallback((id = editing ? tool.id : undefined) => {
    if (!values) return Promise.resolve(null);
    const params = Object.fromEntries(['host', 'scheme', 'location', 'path_rewrite', 'priority', 'subtree', 'subtree_exclude', 'client_id']
      .map(key => [key, values[key]]));
    applyHostRouteConditions(params);
    return actionRequest(actions, 'hosts', 'preview', { id }, {
      ...params, samples,
    });
  }, [actions, editing, tool.id, values, samples]);

  useEffect(() => {
    if (resource !== 'hosts' || !values?.host.trim() || savedID || busy) return;
    let current = true;
    const timer = window.setTimeout(() => {
      void previewHost()?.then(result => { if (current) setPreview(result); })
        .catch(error => { if (current) setPreview({ error: error.message }); });
    }, 350);
    return () => { current = false; window.clearTimeout(timer); };
  }, [busy, previewHost, resource, savedID, values?.host]);

  useEffect(() => {
    setSuggestion(undefined);
    if (!suggestionHost || !actions.has('hosts:cert_suggestion')) return;
    let current = true;
    const timer = window.setTimeout(() => {
      void actionRequest(actions, 'hosts', 'cert_suggestion', { host: suggestionHost, exclude_id: tool.id, client_id: selectedID })
        .then(result => { if (current) setSuggestion(result); })
        .catch(() => {});
    }, 350);
    return () => { current = false; window.clearTimeout(timer); };
  }, [actions, selectedID, suggestionHost, tool.id]);

  async function submit(event: FormEvent) {
    event.preventDefault();
    if (!values || busy || pending.current || savedID || warning || unsupportedMode) return;
    pending.current = true;
    setFieldError(undefined);
    setBusy(true);
    try {
      const { https_mode, cert_mode, ...body } = values;
      const local = body.time_limit?.length === 16 ? body.time_limit + ':00' : body.time_limit;
      if (local === expiry.local) body.time_limit = expiry.instant;
      if (resource === 'hosts') {
        applyHostRouteConditions(body);
        body.https_just_proxy = https_mode === 'passthrough' ? '1' : '0';
        body.tls_offload = https_mode === 'offload' ? '1' : '0';
        body.auto_ssl = https_mode !== 'passthrough' && cert_mode === 'auto' ? '1' : '0';
      }
      if (resource === 'clients') delete body.client_id;
      if (body.type === 'httpProxy' || body.type === 'socks5') {
        body.enable_http = body.type === 'httpProxy' ? '1' : '0';
        body.enable_socks5 = body.type === 'socks5' ? '1' : '0';
        body.type = 'mixProxy';
      }
      if (resource === 'tunnels' && !visibleField(fields.find(field => field.key === 'server_ip')!, discovery, editing, values) && !editing) delete body.server_ip;
      if (resource === 'tunnels' && body.type !== 'mixProxy') {
        body.enable_http = '0';
        body.enable_socks5 = '0';
      }
      if (resource === 'tunnels' && body.type === 'clientlink') body.port = body.link_port;
      delete body.link_port;
      if (!editing) delete body.flow_reset;
      const result = await actionRequest(actions, resource, editing ? 'update' : 'create', editing ? { id: tool.id } : {}, body);
      setBaseline(JSON.stringify(values));
      notify(result.count > 1 ? t('已创建 {n} 条隧道').replace('{n}', result.count) : result.msg || t('修改已保存'));
      const id = result.id || tool.id;
      if (resource === 'hosts' && id && result.warn) {
        const savedPreview = await previewHost(id).catch(() => null);
        if (savedPreview?.warnings?.some((warning: AnyRecord) => warning.loses)) {
          setSavedID(id);
          setPreview(savedPreview);
          return;
        }
      }
      if (result.warn) setWarning(result.warn === 'open proxy, anyone can use it'
        ? '此代理未配置访问限制，任何能访问监听端口的人均可使用。'
        : result.warn);
      else onSaved();
    } catch (error) {
      const message = (error as Error).message;
      const name = resourceErrorField(message);
      const field = name && (formRef.current?.querySelector<HTMLElement>(`button[data-picker="${name}"]`) ||
        formRef.current?.querySelector<HTMLElement>(`[name="${name}"]:not([type="hidden"])`));
      if (field) {
        const group = field.closest<HTMLElement>('[data-editor-group]')?.dataset.editorGroup;
        flushSync(() => {
          setBusy(false);
          if (group) setGroup(group);
          setFieldError({ name, message });
        });
        field.scrollIntoView({ block: 'center' });
        field.focus();
      } else notify(message, 'error');
    }
    finally {
      pending.current = false;
      setBusy(false);
    }
  }

  async function readCertificateFile(name: string, file: File) {
    if (busy || pending.current) return;
    pending.current = true;
    setBusy(true);
    try { set(name, await file.text()); }
    catch (error) { notify((error as Error).message, 'error'); }
    finally {
      pending.current = false;
      setBusy(false);
    }
  }

  async function refreshPreview() {
    setBusy(true);
    try {
      setPreview(await previewHost());
    } catch (error) { notify((error as Error).message, 'error'); }
    finally { setBusy(false); }
  }

  async function moveSavedRoute() {
    if (!savedID || busy) return;
    setBusy(true);
    try {
      for (let remaining = moves; remaining > 0; remaining--) {
        await actionRequest(actions, 'hosts', 'move', { id: savedID }, { dir: 'up' });
      }
      onSaved();
    } catch (error) {
      notify((error as Error).message, 'error');
      await previewHost(savedID)?.then(setPreview).catch(() => setPreview(null));
    } finally { setBusy(false); }
  }

  function reuseCertificate() {
    if (!suggestion) return;
    setValues(current => ({ ...current, cert_mode: 'upload', cert_file: suggestion.cert_file, key_file: suggestion.key_file }));
    notify(t('证书已填入表单'));
  }

  const close = () => { if (savedID || warning) onSaved(); else onClose(); };
  const moves = Math.max(0, ...(preview?.warnings || []).filter((warning: AnyRecord) => warning.loses).map((warning: AnyRecord) => Number(warning.moves || 0)));
  const groups = new Map<string, Field[]>();
  for (const field of fields) {
    if (resource === 'hosts' && ['location', 'path_rewrite', 'https_just_proxy', 'tls_offload', 'auto_ssl'].includes(field.key)) continue;
    if (field.key === 'priority' && !values?.location.trim().startsWith('~')) continue;
    if (field.key === 'subtree' && !values?.host.trim().startsWith('*')) continue;
    if (field.key === 'subtree_exclude' && (!values?.host.trim().startsWith('*') || values.subtree !== '1')) continue;
    if (field.key === 'auto_https' && !tls) continue;
    if (['cert_file', 'key_file'].includes(field.key) && (!certificate || values?.cert_mode !== 'upload')) continue;
    if (!visibleField(field, discovery, editing, values || {})) continue;
    const group = field.group || '基础';
    groups.set(group, [...(groups.get(group) || []), field]);
  }
  const groupOrder: Record<Resource, string[]> = {
    clients: ['基础', '配额', '安全'],
    tunnels: ['基础', '路由', '配额', '安全', '健康检查'],
    hosts: ['基础', '请求处理', 'TLS', '配额', '安全', '健康检查'],
  };
  const groupNames = groupOrder[resource].filter(name => groups.has(name));
  const activeGroup = groupNames.includes(group) ? group : '基础';
  const additionalPanels = groupNames.map((name, index) => name === activeGroup ? '' : `${formID}-panel-${index}`).filter(Boolean);
  function toggleGroups(event: MouseEvent<HTMLButtonElement>) {
    const button = event.currentTarget;
    flushSync(() => setExpandAll(!expandAll));
    // Start at the first revealed group, or return to the control below the restored group.
    const target = expandAll ? button : document.getElementById(additionalPanels[0])?.querySelector<HTMLElement>('h3');
    target?.focus({ preventScroll: true });
    target?.scrollIntoView({ block: 'nearest' });
  }
  const renderField = (field: Field) => {
    const name = field.key;
    const value = values?.[name] ?? '';
    const error = fieldError?.name === name ? t(fieldError.message) : undefined;
    const errorID = error ? `${formID}-${name}-error` : undefined;
    const available = name === 'type' ? supportedModes?.filter(mode =>
      !editing || (mode === 'clientlink') === (value === 'clientlink')) : field.options;
    const options = available && (available.includes(value) || !value ? available : [...available, value]);
    const fixedLocal = name === 'local_proxy' && !!selectedID && Number(selectedID) < 0;
    const registrationURL = discovery.app.web_base_url + '/ip/register?key=' + encodeURIComponent(value);
    if (name === 'link_client_id') return <ClientPicker key={name} field managed name={name} label={field.label}
      error={error} actions={actions} value={value === '0' ? '' : value}
      onChange={next => set(name, next)} onError={notify} />;
    if (name === 'type') return <div className="field full mode-field" key={name}>
      <span>{t(field.label)}</span>
      <div className="mode-picker" role="radiogroup" aria-label={t(field.label)}>
        {options?.map(option => {
          const selected = value === option;
          const disabled = !supportedModes?.includes(option);
          const help = disabled ? '此类型在当前服务端不可用' : tunnelModeDetails[option];
          return <label className={`mode-option ${selected ? 'selected' : ''}`} key={option}>
            <input name={name} type="radio" value={option} checked={selected} disabled={disabled} onChange={() => set(name, option)} />
            <span className="mode-option-copy"><strong>{t(fieldOptionLabel(field, option))}</strong>{help && <small>{t(help)}</small>}</span>
          </label>;
        })}
      </div>
    </div>;
    const label = t(name === 'target' && values?.type === 'secret' ? '默认目标地址' : field.label);
    if (options) return <SinglePicker key={name} field name={name} label={label} value={fixedLocal ? '1' : value}
      options={options.map(option => ({
        value: option, label: available?.includes(option) ? t(fieldOptionLabel(field, option)) : option,
      }))}
      error={error} disabled={fixedLocal} onChange={next => set(name, next)} />;
    const fieldID = formID + '-' + name;
    if (name === 'register_key') return <div key={name} className="field key-field">
      <label htmlFor={fieldID}>{label}</label>
      <div className="key-input">
        <input id={fieldID} name={name} aria-invalid={!!error || undefined} aria-describedby={errorID} value={value} onChange={event => set(name, event.target.value)} />
        <button type="button" className="icon-btn" aria-label={t('生成密钥')} onClick={() =>
          set(name, Array.from(crypto.getRandomValues(new Uint8Array(16)), byte => byte.toString(16).padStart(2, '0')).join(''))}>
          <KeyRound aria-hidden="true" /><span className="key-hint" aria-hidden="true">{t('生成密钥')}</span>
        </button>
      </div>
      {error && <small className="field-error" role="alert" id={errorID}>{error}</small>}
      {value && <div className="row-actions">
        <a className="btn" href={registrationURL} target="_blank" rel="noreferrer">{t('登记链接')}</a>
        <button className="btn" type="button" onClick={() => void copyText(new URL(registrationURL, location.href).href)
          .then(() => notify(t('已复制'))).catch(error => notify(t(error.message), 'error'))}>{t('复制登记链接')}</button>
      </div>}
    </div>;
    return <label key={name} className={`field ${field.area ? 'full' : ''}`}>{label}
      {field.area ? <textarea name={name} aria-invalid={!!error || undefined} aria-describedby={errorID} value={value} rows={3} onChange={event => set(name, event.target.value)}
        onDragOver={['cert_file', 'key_file'].includes(name) ? event => event.preventDefault() : undefined}
        onDrop={['cert_file', 'key_file'].includes(name) ? event => {
          const file = event.dataTransfer.files[0];
          if (!file) return;
          event.preventDefault();
          void readCertificateFile(name, file);
        } : undefined} />
        : <input name={name} aria-invalid={!!error || undefined} aria-describedby={errorID} required={field.required} value={value} type={field.secret ? 'password' : field.numeric ? 'number' : name === 'time_limit' ? 'datetime-local' : 'text'}
          step={name === 'time_limit' ? 1 : undefined}
          onChange={event => set(name, event.target.value)} />}
      {error && <small className="field-error" role="alert" id={errorID}>{error}</small>}
    </label>;
  };

  const titles = {
    clients: ['新建客户端', '编辑客户端'],
    tunnels: values?.type === 'clientlink' ? ['新建客户端互联', '编辑客户端互联'] : ['新建隧道', '编辑隧道'],
    hosts: ['新建域名代理', '编辑域名代理'],
  };
  return <Drawer title={t(savedID ? '规则已保存' : warning ? '修改已保存' : titles[resource][editing ? 1 : 0])}
    subtitle={tool.id && editing ? '#' + tool.id : t('填写配置后立即生效')} onClose={close} canDismiss={canDismiss} busy={busy}
    footer={<>
      <button className="btn" type="button" disabled={busy} onClick={() => { if (canDismiss()) close(); }}>{t(savedID || warning ? '返回列表' : '取消')}</button>
      {!savedID && !warning && editing && resource !== 'clients' && actions.has(resource + ':create') &&
        <button className="btn" type="button" disabled={busy} onClick={() => {
          if (resource === 'tunnels') set(values?.type === 'clientlink' ? 'link_port' : 'port', '');
          setCopying(true);
        }}>{t('复制为新资源')}</button>}
      {savedID ? moves > 0 && actions.has('hosts:move') && <button className="btn primary" disabled={busy} onClick={() => void moveSavedRoute()}>{t('前移到冲突规则之前')}</button>
        : !warning && <button className="btn primary" form={formID} type="submit" disabled={busy || !values || unsupportedMode}>{t(busy ? '保存中…' : '保存')}</button>}
    </>}>
    {warning ? <p className="save-warning" role="alert">{t(warning)}</p> : savedID ? preview && <RoutePreview preview={preview} /> : !values ? <p role="status">{t('载入中')}</p> : <form ref={formRef} id={formID} onSubmit={submit} onInvalidCapture={event => {
      const invalid = (event.target as HTMLElement).closest<HTMLElement>('[data-editor-group]')?.dataset.editorGroup;
      if (!expandAll && invalid && invalid !== activeGroup) flushSync(() => setGroup(invalid));
    }}>
      <fieldset className={`editor-fields resource-form ${expandAll ? 'expanded' : ''}`} disabled={busy} aria-busy={busy}>
      {!expandAll && groupNames.length > 0 && <div className="tabs" role="tablist" aria-label={t('表单分组')} onKeyDown={event => {
        if (!['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(event.key)) return;
        const index = groupNames.indexOf(activeGroup);
        event.preventDefault();
        const next = event.key === 'Home' ? 0 : event.key === 'End' ? groupNames.length - 1 :
          (index + (event.key === 'ArrowLeft' ? -1 : 1) + groupNames.length) % groupNames.length;
        setGroup(groupNames[next]);
        event.currentTarget.querySelectorAll<HTMLButtonElement>('[role="tab"]')[next]?.focus();
      }}>{groupNames.map((name, index) => <button className={`tab ${activeGroup === name ? 'active' : ''}`}
        type="button" role="tab" id={`${formID}-tab-${index}`} aria-controls={`${formID}-panel-${index}`}
        key={name} aria-selected={activeGroup === name} tabIndex={activeGroup === name ? 0 : -1} onClick={() => setGroup(name)}>{t(name)}</button>)}</div>}
      {groupNames.map((name, index) => <div className="tab-panel" role={expandAll ? undefined : 'tabpanel'} id={`${formID}-panel-${index}`}
        aria-labelledby={expandAll ? undefined : `${formID}-tab-${index}`} key={name} hidden={!expandAll && activeGroup !== name} data-editor-group={name}>
        {expandAll && <h3 tabIndex={-1}>{t(name)}</h3>}
        <div className="form-grid">
          {name === '基础' && resource !== 'clients' && <ClientPicker field error={fieldError?.name === 'client_id' ? t(fieldError.message) : undefined} actions={actions} value={values.client_id}
            managed={values.type === 'clientlink'} label={values.type === 'clientlink' ? '客户端 A（监听端）' : undefined}
            initial={currentClient} onChange={value => set('client_id', value)} onError={notify} />}
          {name === '请求处理' && <RouteFields location={values.location} rewrite={values.path_rewrite} preview={preview} change={set} />}
          {name === 'TLS' && tls && <SinglePicker field name="https_mode" label={t('HTTPS 模式')} value={values.https_mode}
            options={[{ value: 'proxy', label: t('HTTPS 反向代理') }, { value: 'offload', label: t('TLS 卸载') }, { value: 'passthrough', label: t('TLS 透传') }]}
            onChange={mode => set('https_mode', mode)} />}
          {name === 'TLS' && certificate && <SinglePicker field name="cert_mode" label={t('证书来源')} value={values.cert_mode}
            options={[{ value: 'default', label: t('默认服务器证书') }, { value: 'auto', label: t('自动申请证书') }, { value: 'upload', label: t('自定义证书') }]}
            onChange={mode => setValues(previous => ({ ...previous, cert_mode: mode, ...(mode === 'upload' ? {} : { cert_file: '', key_file: '' }) }))} />}
          {groups.get(name)?.map(renderField)}
        </div>
      {name === '请求处理' && <section className="route-preview-section">
        <div className="route-preview-input">
          <label className="field">{t('预览路径')}<textarea value={samples} onChange={event => setSamples(event.target.value)} rows={2} placeholder={t('留空使用示例，每行可输入一个路径')} /></label>
          <button type="button" className="btn" disabled={busy} onClick={() => void refreshPreview()}>{t('预览路由')}</button>
        </div>
        {preview && <RoutePreview preview={preview} />}
      </section>}
      {name === 'TLS' && suggestion && suggestionHost && <div className="row-actions">
        <span>{t('可复用的证书')} · {suggestion.source_host} {suggestion.source_location}</span>
        <button type="button" className="btn" disabled={busy} onClick={reuseCertificate}>{t('复用证书')}</button>
      </div>}
      </div>)}
      {additionalPanels.length > 0 && <div className="form-group-actions">
        <button type="button" className="link-btn" aria-expanded={expandAll} aria-controls={additionalPanels.join(' ')}
          onClick={toggleGroups}>
          {t(expandAll ? '收起' : '展开')}
          {expandAll ? <ChevronUp size={14} aria-hidden="true" /> : <ChevronDown size={14} aria-hidden="true" />}
        </button>
      </div>}
      </fieldset>
    </form>}
  </Drawer>;
}

function applyHostRouteConditions(values: Record<string, string>) {
  if (!values.location.trim().startsWith('~')) values.priority = '0';
  if (!values.host.trim().startsWith('*')) values.subtree = '0';
  if (values.subtree !== '1') values.subtree_exclude = '';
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

function resourceErrorField(message: string) {
  const errors: Array<[RegExp, string]> = [
    [/client (can not be found|is not exist|id not found)/i, 'client_id'],
    [/port (cannot be opened|is not allowed|already in use)|invalid port/i, 'port'],
    [/host has exist|invalid (domain|host)/i, 'host'],
    [/vkey duplicate/i, 'vkey'],
    [/registration key duplicate/i, 'register_key'],
    [/web login username duplicate/i, 'web_username'],
  ];
  return errors.find(([pattern]) => pattern.test(message))?.[1] || '';
}
