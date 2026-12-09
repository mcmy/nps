import { Pause, Play, RefreshCw } from 'lucide-react';
import { useI18n } from '../lib/i18n';

export default function RefreshControls({ auto, onRefresh, loading }: {
  auto?: { running: boolean; toggle: () => void };
  onRefresh: () => void;
  loading?: boolean;
}) {
  const { t } = useI18n();
  const refresh = <button type="button" className="icon-btn" onClick={() => { if (!loading) onRefresh(); }} aria-label={t('刷新')}
    title={t('立即刷新')} aria-disabled={loading || undefined} aria-busy={loading || undefined}><RefreshCw className={loading ? 'spin' : ''} /></button>;
  if (!auto) return refresh;
  const label = t(auto.running ? '暂停刷新' : '恢复刷新');
  return <div className="refresh-controls" role="group" aria-label={t('刷新')}>
    <button type="button" className="icon-btn" onClick={auto.toggle} aria-label={t('自动刷新')} title={label}
      aria-description={label} aria-pressed={auto.running}>{auto.running ? <Pause /> : <Play />}</button>
    {refresh}
  </div>;
}
