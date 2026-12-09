import { RefreshCw } from 'lucide-react';
import { useI18n } from '../lib/i18n';

export default function CaptchaRefresh({ src, onRefresh }: { src: string; onRefresh: () => void }) {
  const { t } = useI18n();
  const label = t('换一张');
  return <button type="button" className="btn captcha-refresh" onClick={onRefresh} aria-label={label} title={label}>
    <img className="captcha-image" src={src} alt="" width="80" height="36" />
    <RefreshCw aria-hidden="true" />
  </button>;
}
