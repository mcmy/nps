import { useEffect, useState, type FormEvent } from 'react';
import { baseFromLocation, request } from '../lib/api';
import { useI18n } from '../lib/i18n';
import type { Discovery } from '../lib/types';
import SinglePicker from './SinglePicker';

export default function IPRegistration({ discovery, onClose, loginURL }: { discovery: Pick<Discovery, 'routes' | 'features'>; onClose?: () => void; loginURL?: string }) {
  const { t } = useI18n();
  const [captcha, setCaptcha] = useState<{ id: string; url: string }>();
  const [message, setMessage] = useState('');
  const [busy, setBusy] = useState(false);
  const [hours, setHours] = useState('0');
  async function refreshCaptcha() {
    if (discovery.features.open_captcha) setCaptcha(await request(discovery.routes.captcha_new));
  }
  useEffect(() => { void refreshCaptcha().catch(error => setMessage(error.message)); }, [discovery]);

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setBusy(true);
    const form = new URLSearchParams();
    for (const [key, value] of new FormData(event.currentTarget)) form.set(key, String(value));
    try {
      const result = await request(discovery.routes.ip_register, { method: 'POST', body: form });
      setMessage([result.msg, result.ip, result.until].filter(Boolean).join(' · '));
    } catch (error) { setMessage((error as Error).message); }
    finally {
      await refreshCaptcha().catch(error => setMessage(error.message));
      setBusy(false);
    }
  }

  const key = new URLSearchParams(location.search).get('key') || '';
  return <main className="auth-screen"><section className="auth-panel">
    <h1>{t('登记访问 IP')}</h1>
    <form className="form-grid" onSubmit={submit}>
      <label className="field full">{t('登记密钥')}<input name="key" type="password" defaultValue={key} required /></label>
      <SinglePicker field className="full" name="hours" label={t('有效时长')} value={hours} onChange={setHours}
        options={[{ value: '0', label: t('密钥允许的最长时长') }, ...[1, 2, 4, 8, 12, 24, 72, 168, 720].map(hours => ({
          value: String(hours), label: hours < 24 ? `${hours} h` : `${hours / 24} d`,
        }))]} />
      {captcha && <div className="field full"><label htmlFor="register-captcha">{t('图形验证码')}</label>
        <div className="captcha-row"><input type="hidden" name="captcha_id" value={captcha.id} />
          <input id="register-captcha" name="captcha" required />
          <button type="button" onClick={() => void refreshCaptcha().catch(error => setMessage(error.message))}><img src={captcha.url} alt={t('换一张')} /></button>
        </div>
      </div>}
      <div className="page-actions">
        <button type="submit" className="btn primary" disabled={busy || (!!discovery.features.open_captcha && !captcha)}>{t('登记访问 IP')}</button>
        {onClose && <button type="button" className="btn" onClick={onClose}>{t('返回控制台')}</button>}
        {loginURL && <a className="btn" href={loginURL}>{t('返回控制台')}</a>}
      </div>
    </form>
    <p role="status">{message}</p>
  </section></main>;
}

export function StandaloneIPRegistration() {
  type Options = { open_captcha: boolean; login_url: string };
  const [options, setOptions] = useState<Options>();
  const [error, setError] = useState('');
  const base = baseFromLocation();
  useEffect(() => {
    document.documentElement.dataset.theme = localStorage.getItem('nps-theme') || 'light';
    void request<Options>(base + '/api/v1/ip/register/options').then(setOptions).catch(error => setError(error.message));
  }, [base]);
  return options ? <IPRegistration discovery={{
    routes: { ip_register: base + '/ip/register', captcha_new: base + '/captcha/new' },
    features: options,
  }} loginURL={options.login_url} /> : <p role="status">{error}</p>;
}
