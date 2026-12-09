import { useRef, useState } from 'react';
import { useI18n } from '../lib/i18n';
import type { AnyRecord } from '../lib/types';

const modes: Record<string, string> = {
  raw: '原始规则', site: '整个站点', prefix: '路径前缀', strong: '优先前缀',
  exact: '精确路径', regex: '正则表达式', folded: '忽略大小写的正则表达式',
};
const rewriteModes: Record<string, string> = {
  raw: '自定义模板', keep: '保持原路径', strip: '去除前缀', swap: '替换前缀', fixed: '固定路径',
};
const warnings: Record<string, string> = {
  shadowed_by_regex: '先匹配了另一条正则规则',
  blocked_by_noregex: '优先前缀禁止匹配正则规则',
  equal_priority_overlap: '同优先级的规则重叠，将按条目顺序决定',
};

function slash(value: string) {
  const path = value.trim();
  return path && !path.startsWith('/') ? '/' + path : path;
}

function routeInput(location: string) {
  const value = location.trim();
  if (!value || value === '/') return { mode: 'site', path: '' };
  for (const [prefix, mode] of [['~*', 'folded'], ['~', 'regex'], ['=', 'exact'], ['^~', 'strong']]) {
    if (value.startsWith(prefix)) return { mode, path: value.slice(prefix.length).trim() };
  }
  return { mode: value.startsWith('/') && value.endsWith('/') ? 'prefix' : 'raw', path: value };
}

function rewriteInput(rewrite: string, routeMode: string) {
  if (!rewrite) return { mode: 'keep', replacement: '' };
  const prefix = ['site', 'prefix', 'strong'].includes(routeMode);
  if (prefix && rewrite === '${suffix}') return { mode: 'strip', replacement: '' };
  const plain = (value: string) => !value.replaceAll('$$', '').includes('$');
  const swap = rewrite.endsWith('${suffix}') ? rewrite.slice(0, -9) : '';
  if (prefix && swap.startsWith('/') && plain(swap)) return { mode: 'swap', replacement: swap.replaceAll('$$', '$') };
  if (rewrite.startsWith('/') && plain(rewrite)) return { mode: 'fixed', replacement: rewrite.replaceAll('$$', '$') };
  return { mode: 'raw', replacement: '' };
}

export default function RouteFields({ location, rewrite, preview, change }: {
  location: string; rewrite: string; preview: AnyRecord | null; change: (key: string, value: string) => void;
}) {
  const { t } = useI18n();
  const [matchInput, setMatchInput] = useState(() => routeInput(location));
  const [rewriteState, setRewriteState] = useState(() => rewriteInput(rewrite, matchInput.mode));
  const template = useRef<HTMLInputElement>(null);
  const { mode, path } = matchInput;
  const { replacement } = rewriteState;
  const matchMode = routeInput(location).mode;
  const regex = matchMode === 'regex' || matchMode === 'folded';
  const sample = preview?.samples?.find((candidate: AnyRecord) => candidate.matches);
  const allowedRewrite = Object.entries(rewriteModes).filter(([key]) =>
    key !== 'swap' && key !== 'strip' || (!regex && matchMode !== 'exact' && !(key === 'strip' && matchMode === 'site')));
  const rewriteMode = allowedRewrite.some(([key]) => key === rewriteState.mode) ? rewriteState.mode : 'raw';
  const variables: Array<[string, string?]> = [['${path}', sample?.path]];
  if (!regex && matchMode !== 'exact') variables.push(['${suffix}']);
  if (regex) preview?.groups?.forEach((name: string, index: number) => {
    variables.push([`$${index + 1}`, sample?.captures?.[index]]);
    if (name) variables.push(['${' + name + '}', sample?.captures?.[index]]);
  });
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
      case 'swap': return literal ? literal.replace(/\/+$/, '') + '${suffix}' : '';
      case 'fixed': return literal;
      default: return rewrite;
    }
  }
  return <>
    <label className="field">{t('匹配方式')}<select value={mode} onChange={event => {
      const next = event.target.value;
      const nextPath = routeInput(location).path;
      setMatchInput({ mode: next, path: nextPath });
      change('location', compose(next, nextPath));
    }}>{Object.entries(modes).map(([key, label]) => <option key={key} value={key}>{t(label)}</option>)}</select></label>
    {mode === 'raw' ? <label className="field">{t('规则')}<input name="location" value={location} onChange={event => change('location', event.target.value)} /></label>
      : mode !== 'site' && <label className="field">{t('匹配路径')}<input required value={path} onChange={event => {
        setMatchInput({ mode, path: event.target.value }); change('location', compose(mode, event.target.value));
      }} /></label>}
    <label className="field">{t('路径改写')}<select value={rewriteMode} onChange={event => {
      setRewriteState({ mode: event.target.value, replacement });
      change('path_rewrite', composeRewrite(event.target.value, replacement));
    }}>{allowedRewrite.map(([key, label]) => <option key={key} value={key}>{t(label)}</option>)}</select></label>
    {rewriteMode === 'raw' ? <>
      <label className="field">{t('改写模板')}<input ref={template} name="path_rewrite" value={rewrite} onChange={event => change('path_rewrite', event.target.value)} /></label>
      <div className="row-actions form-span route-variables">{variables.map(([token, value]) => <button className="btn" type="button" key={token} onClick={() => {
        const input = template.current;
        const start = input?.selectionStart ?? rewrite.length;
        const end = input?.selectionEnd ?? rewrite.length;
        change('path_rewrite', rewrite.slice(0, start) + token + rewrite.slice(end));
        requestAnimationFrame(() => { input?.focus(); input?.setSelectionRange(start + token.length, start + token.length); });
      }}><code>{token}</code>{value !== undefined && <span>{value || '""'}</span>}</button>)}</div>
    </>
      : ['swap', 'fixed'].includes(rewriteMode) && <label className="field">{t('新路径')}<input value={replacement} onChange={event => {
        setRewriteState({ mode: rewriteMode, replacement: event.target.value }); change('path_rewrite', composeRewrite(rewriteMode, event.target.value));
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
    {preview.samples?.length > 0 && <div className="table-wrap route-entry-table" role="region" aria-label={t('预览路由')} tabIndex={0}><table>
      <thead><tr><th>{t('预览路径')}</th><th>{t('命中条目')}</th><th>{t('本规则捕获组')}</th><th>{t('本规则改写路径')}</th></tr></thead>
      <tbody>{preview.samples.map((sample: AnyRecord) => <tr key={sample.path}>
        <td className="mono">{sample.path}</td><td>{sample.won ? t('本规则') : sample.winner ? [sample.winner.pattern, sample.winner.location, sample.winner.id && '#' + sample.winner.id].filter(Boolean).join(' · ') : t('无匹配')}</td>
        <td className="mono">{sample.captures?.map((value: string, index: number) => `$${index + 1} = ${value}`).join(' · ') || '—'}</td><td className="mono">{sample.own_rewritten || sample.rewritten || '—'}</td>
      </tr>)}</tbody>
    </table></div>}
    {[['inherited_hosts', '继承到子域名'], ['overriding_hosts', '覆盖的条目'], ['excluded_hosts', '排除的条目']].map(([key, label]) =>
      preview[key]?.length > 0 && <p key={key}>{t(label)} · {preview[key].join(', ')}</p>)}
    <RouteWarnings entries={preview.warnings} />
  </div>;
}

export function RouteWarnings({ entries }: { entries?: AnyRecord[] }) {
  const { t } = useI18n();
  if (!entries?.length) return null;
  return <details className="route-disclosure" open><summary>{t('路由警告')}</summary><ul>
    {entries.map((warning, index) => <li key={index}>
      {t(warnings[warning.reason] || warning.reason)}
      {warning.loses !== undefined && <> · {t(warning.loses ? '本规则让位' : '另一条规则让位')}</>}
      {warning.entry ? <> · {warning.entry.pattern} {warning.entry.location}{warning.entry.id > 0 && ` #${warning.entry.id}`}</>
        : warning.other > 0 && ` · #${warning.other}`}
      {warning.witness && <> · <code>{warning.witness}</code></>}
    </li>)}
  </ul></details>;
}
