import { useState } from 'react';
import { useI18n } from '../lib/i18n';
import type { AnyRecord } from '../lib/types';

const modes: Record<string, string> = {
  raw: '原始规则', site: '整个站点', prefix: '路径前缀', strong: '优先前缀',
  exact: '精确路径', regex: '正则表达式', folded: '忽略大小写的正则表达式',
};
const rewriteModes: Record<string, string> = {
  raw: '自定义模板', keep: '保持原路径', strip: '去除前缀', swap: '替换前缀', fixed: '固定路径',
};

function slash(value: string) {
  const path = value.trim();
  return path && !path.startsWith('/') ? '/' + path : path;
}

export default function RouteFields({ location, rewrite, change }: {
  location: string; rewrite: string; change: (key: string, value: string) => void;
}) {
  const { t } = useI18n();
  const [mode, setMode] = useState('raw');
  const [path, setPath] = useState('');
  const [rewriteMode, setRewriteMode] = useState('raw');
  const [replacement, setReplacement] = useState('');
  function compose(nextMode: string, value: string) {
    const path = value.trim();
    switch (nextMode) {
      case 'site': return '/';
      case 'exact': return path ? '= ' + slash(path) : '';
      case 'regex': case 'folded': return path ? (nextMode === 'regex' ? '~ ' : '~* ') + path : '';
      case 'prefix': case 'strong':
        return path ? (nextMode === 'strong' ? '^~ ' : '') + slash(path).replace(/\/+$/, '') + '/' : '';
      default: return location;
    }
  }
  function composeRewrite(mode: string, value: string) {
    const literal = slash(value).split('$').join('$$');
    switch (mode) {
      case 'keep': return '';
      case 'strip': return '${suffix}';
      case 'swap': return literal.replace(/\/+$/, '') + '${suffix}';
      case 'fixed': return literal;
      default: return rewrite;
    }
  }
  return <>
    <label className="field">{t('匹配方式')}<select value={mode} onChange={event => {
      setMode(event.target.value);
      change('location', compose(event.target.value, path));
    }}>{Object.entries(modes).map(([key, label]) => <option key={key} value={key}>{t(label)}</option>)}</select></label>
    {mode === 'raw' ? <label className="field">{t('规则')}<input name="location" value={location} onChange={event => change('location', event.target.value)} /></label>
      : mode !== 'site' && <label className="field">{t('匹配路径')}<input required value={path} onChange={event => {
        setPath(event.target.value); change('location', compose(mode, event.target.value));
      }} /></label>}
    <label className="field">{t('路径改写')}<select value={rewriteMode} onChange={event => {
      setRewriteMode(event.target.value);
      change('path_rewrite', composeRewrite(event.target.value, replacement));
    }}>{Object.entries(rewriteModes).map(([key, label]) => <option key={key} value={key}>{t(label)}</option>)}</select></label>
    {rewriteMode === 'raw' ? <label className="field">{t('改写模板')}<input name="path_rewrite" value={rewrite} onChange={event => change('path_rewrite', event.target.value)} /></label>
      : ['swap', 'fixed'].includes(rewriteMode) && <label className="field">{t('新路径')}<input value={replacement} onChange={event => {
        setReplacement(event.target.value); change('path_rewrite', composeRewrite(rewriteMode, event.target.value));
      }} /></label>}
  </>;
}

export function RoutePreview({ preview }: { preview: AnyRecord }) {
  const { t } = useI18n();
  if (preview.error) return <p role="alert">{preview.error}</p>;
  return <div className="route-preview">
    {preview.duplicate && <p role="alert">{t('已有相同规则')}</p>}
    {!!preview.place && <p>{t('生效顺序')} {preview.place} / {preview.total}</p>}
    {preview.groups?.length > 0 && <p>{t('捕获组')} {preview.groups.map((name: string, index: number) => '$' + (index + 1) + (name ? ' · ' + name : '')).join(', ')}</p>}
    {preview.samples?.length > 0 && <div className="table-wrap"><table>
      <thead><tr><th>{t('预览路径')}</th><th>{t('命中条目')}</th><th>{t('改写路径')}</th></tr></thead>
      <tbody>{preview.samples.map((sample: AnyRecord) => <tr key={sample.path}>
        <td>{sample.path}</td><td>{sample.winner?.pattern || '—'}</td><td>{sample.rewritten || sample.own_rewritten || '—'}</td>
      </tr>)}</tbody>
    </table></div>}
    {[['inherited_hosts', '继承到子域名'], ['overriding_hosts', '覆盖的条目'], ['excluded_hosts', '排除的条目']].map(([key, label]) =>
      preview[key]?.length > 0 && <p key={key}>{t(label)} · {preview[key].join(', ')}</p>)}
    {preview.warnings?.length > 0 && <details open><summary>{t('路由警告')}</summary><pre className="console-output">{JSON.stringify(preview.warnings, null, 2)}</pre></details>}
  </div>;
}
