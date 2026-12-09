import { ChevronLeft, ChevronRight } from 'lucide-react';
import { useEffect, useState } from 'react';
import { useI18n } from '../lib/i18n';
import SinglePicker from './SinglePicker';

export const pageSizes = [5, 10, 20, 25, 50, 100, 0];

export function readPageSize(value: string | null) {
  return value !== null && pageSizes.includes(Number(value)) ? Number(value) : 25;
}

export default function Pagination({ page, size, total, loading, setPage, setSize }: {
  page: number; size: number; total: number; loading?: boolean;
  setPage: (page: number) => void; setSize: (size: number) => void;
}) {
  const { t } = useI18n();
  const pageCount = size ? Math.max(1, Math.ceil(total / size)) : 1;
  const [jump, setJump] = useState(String(page));
  useEffect(() => { setJump(String(page)); }, [page]);
  useEffect(() => { if (!loading && page > pageCount) setPage(pageCount); }, [loading, page, pageCount, setPage]);
  return <div className="pagination">
    <span>{total ? `${size ? (page - 1) * size + 1 : 1}-${size ? Math.min(page * size, total) : total} / ${total}` : '0 / 0'}</span>
    <div className="page-size"><span>{t('每页')}</span><SinglePicker label={t('每页')} value={String(size)}
      options={pageSizes.map(value => ({ value: String(value), label: value ? String(value) : t('全部') }))}
      onChange={value => { setSize(Number(value)); setPage(1); }} /></div>
    <button className="icon-btn" disabled={page <= 1 || loading} onClick={() => setPage(page - 1)} title={t('上一页')} aria-label={t('上一页')}><ChevronLeft /></button>
    <strong>{page} / {pageCount}</strong>
    <button className="icon-btn" disabled={page >= pageCount || loading} onClick={() => setPage(page + 1)} title={t('下一页')} aria-label={t('下一页')}><ChevronRight /></button>
    {pageCount > 1 && <form className="page-jump" onSubmit={event => {
      event.preventDefault();
      setPage(Number(jump));
    }}>
      <input aria-label={t('页码')} type="number" min={1} max={pageCount} value={jump} required onChange={event => setJump(event.target.value)} />
      <button className="btn" disabled={loading}>{t('跳页')}</button>
    </form>}
  </div>;
}
