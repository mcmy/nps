import { useEffect, useState } from 'react';
import { actionRequest } from '../lib/api';
import { useI18n } from '../lib/i18n';
import type { ActionEntry, AnyRecord } from '../lib/types';
import SinglePicker, { type PickerOption } from './SinglePicker';

export default function ClientPicker({ actions, value, onChange, initial, field, error, onError, fallback = [], name = 'client_id', label, managed = false }: {
  actions: Map<string, ActionEntry>;
  value: string;
  onChange: (value: string) => void;
  initial?: AnyRecord;
  field?: boolean;
  error?: string;
  onError?: (message: string, type: 'error') => void;
  fallback?: PickerOption[];
  name?: string;
  label?: string;
  managed?: boolean;
}) {
  const { t } = useI18n();
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState('');
  const [result, setResult] = useState<{ query: string; rows: AnyRecord[]; total: number }>();
  const [chosen, setChosen] = useState<PickerOption>();
  const search = query.trim();
  const canList = actions.has('clients:list');

  useEffect(() => {
    if ((!field && !open) || !canList) return;
    let current = true;
    const timer = window.setTimeout(async () => {
      try {
        const response = await actionRequest(actions, 'clients', 'list', {}, { offset: 0, limit: 30, search });
        if (current) setResult({ query: search, rows: response.rows || [], total: response.total });
      } catch (error) {
        if (!current) return;
        setResult({ query: search, rows: [], total: 0 });
        onError?.((error as Error).message, 'error');
      }
    }, search ? 250 : 0);
    return () => { current = false; window.clearTimeout(timer); };
  }, [actions, canList, field, onError, open, search]);

  useEffect(() => {
    if (field && !managed && !value && !search && result?.query === '' && result.total === 1 && result.rows.length) {
      onChange(String(result.rows[0].Id));
    }
  }, [field, managed, onChange, result, search, value]);

  function clientOption(client: AnyRecord): PickerOption {
    const id = String(client.Id);
    const remark = client.Remark || client.WebUserName;
    return { value: id, label: remark ? `${id} · ${remark}` : id };
  }
  const matches = new Map<string, PickerOption>();
  for (const client of result?.query === search ? result.rows : []) {
    if (managed && (client.Id <= 0 || client.NoStore || client.NoDisplay)) continue;
    const option = clientOption(client);
    matches.set(option.value, option);
  }
  const filter = search.toLowerCase();
  for (const option of fallback) {
    if (!matches.has(option.value) && option.label.toLowerCase().includes(filter)) {
      matches.set(option.value, option);
    }
  }
  const options = [{ value: '', label: t(field ? '请选择客户端' : '全部客户端') }, ...matches.values()];
  if (value && !matches.has(value)) {
    const initialOption = initial && String(initial.Id) === value ? clientOption(initial) : undefined;
    options.splice(1, 0, chosen?.value === value ? chosen : initialOption ?? { value, label: value });
  }
  // The list filter has always accepted exact IDs, including IDs absent from
  // the client list (for example, a link to a generated or removed client).
  const exactID = !field && /^[+-]?\d+$/.test(search);
  if (exactID && !options.some(option => option.value === search)) {
    options.splice(1, 0, { value: search, label: search });
  }

  return <SinglePicker label={t(label || '客户端 ID')} field={field} error={error} name={field ? name : undefined} required={field}
    value={value} options={options} onChange={next => {
      setChosen(options.find(option => option.value === next));
      onChange(next);
    }}
    search={{
      label: t('搜索客户端'), value: query, onChange: setQuery,
      pending: canList && result?.query !== search, empty: !matches.size && !exactID,
    }}
    onOpenChange={next => {
      setOpen(next);
      if (!next) setQuery('');
    }} />;
}
