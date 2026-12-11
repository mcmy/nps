import { Copy } from 'lucide-react';
import { copyText } from '../lib/clipboard';
import { useI18n } from '../lib/i18n';

export default function CopyButton({ label, value, notify, disabled }: {
  label: string;
  value: string;
  notify: (message: string, type?: 'success' | 'error') => void;
  disabled?: boolean;
}) {
  const { t } = useI18n();
  return <button type="button" className="icon-btn copy-btn" title={t(label)} aria-label={t(label)} disabled={disabled}
    onClick={() => void copyText(value).then(() => notify(t('已复制'))).catch(error => notify(t(error.message), 'error'))}>
    <Copy aria-hidden="true" />
  </button>;
}
