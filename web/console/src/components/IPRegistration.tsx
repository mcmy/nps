import { Languages, Moon, Sun } from 'lucide-react';
import { useCallback, useEffect, useLayoutEffect, useRef, useState, type FormEvent } from 'react';
import { baseFromLocation, request } from '../lib/api';
import { useI18n } from '../lib/i18n';
import type { Discovery } from '../lib/types';
import CaptchaRefresh from './CaptchaRefresh';
import SinglePicker from './SinglePicker';

export default function IPRegistration({ discovery, onClose, loginURL, initialIP, theme, onThemeChange }: {
  discovery: Pick<Discovery, 'routes' | 'features'>; onClose?: () => void; loginURL?: string; initialIP?: string;
  theme: 'light' | 'dark'; onThemeChange: () => void;
}) {
  const { language, setLanguage, t } = useI18n();
  const [visitorIP, setVisitorIP] = useState(initialIP || '');
  const base = baseFromLocation();
  useEffect(() => {
    if (initialIP !== undefined) return;
    const controller = new AbortController();
    void request<{ ip: string }>(base + '/api/v1/ip/register/options', { signal: controller.signal })
      .then(options => setVisitorIP(options.ip)).catch(() => {});
    return () => controller.abort();
  }, [base, initialIP]);
  const [captcha, setCaptcha] = useState<{ id: string; url: string }>();
  const [feedback, setFeedback] = useState<{ message: string; ip?: string; until?: string }>();
  const [busy, setBusy] = useState(false);
  const [hours, setHours] = useState('0');
  const actions = useRef<HTMLDivElement>(null);
  const hasReturnAction = Boolean(onClose || loginURL);
  useLayoutEffect(() => {
    const row = actions.current;
    if (!row || !hasReturnAction) return;
    const submit = row.firstElementChild as HTMLElement;
    const back = row.lastElementChild as HTMLElement;
    const updateLayout = () => {
      // Let flex wrapping determine whether the translated labels fit.
      row.classList.remove('stacked');
      row.classList.toggle('stacked', submit.offsetTop !== back.offsetTop);
    };
    updateLayout();
    const observer = new ResizeObserver(updateLayout);
    observer.observe(row);
    return () => {
      observer.disconnect();
      row.classList.remove('stacked');
    };
  }, [hasReturnAction, language]);
  const refreshCaptcha = useCallback(async () => {
    if (discovery.features.open_captcha) setCaptcha(await request(discovery.routes.captcha_new));
  }, [discovery.features.open_captcha, discovery.routes.captcha_new]);
  const showError = (error: Error) => setFeedback({ message: error.message });
  useEffect(() => { void refreshCaptcha().catch(showError); }, [refreshCaptcha]);

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setBusy(true);
    const form = new URLSearchParams();
    for (const [key, value] of new FormData(event.currentTarget)) form.set(key, String(value));
    try {
      const result = await request(discovery.routes.ip_register, { method: 'POST', body: form });
      setFeedback({ message: result.msg, ip: result.ip, until: result.until });
    } catch (error) { showError(error as Error); }
    finally {
      await refreshCaptcha().catch(showError);
      setBusy(false);
    }
  }

  const key = new URLSearchParams(location.search).get('key') || '';
  return <main className="auth-screen"><div className="auth-tools">
    <button className="icon-btn" type="button" onClick={() => setLanguage(language === 'zh' ? 'en' : 'zh')}
      aria-label={t('切换语言')} title={language === 'zh' ? 'English' : '中文'}><Languages /></button>
    <button className="icon-btn" type="button" onClick={onThemeChange}
      aria-label={t('切换主题')}>{theme === 'dark' ? <Sun /> : <Moon />}</button>
  </div><section className="auth-panel">
    <h1>{t('登记访问 IP')}</h1>
    {visitorIP && <p>{t('当前访问 IP')} <strong className="mono">{visitorIP}</strong></p>}
    <form className="form-grid" onSubmit={submit}>
      <label className="field full">{t('登记密钥')}<input name="key" type="password" defaultValue={key} required /></label>
      <SinglePicker field className="full" name="hours" label={t('有效时长')} value={hours} onChange={setHours}
        options={[{ value: '0', label: t('密钥允许的最长时长') }, ...[1, 2, 4, 8, 12, 24, 72, 168, 720].map(hours => ({
          value: String(hours), label: hours < 24 ? `${hours} h` : `${hours / 24} d`,
        }))]} />
      {captcha && <div className="field full"><label htmlFor="register-captcha">{t('图形验证码')}</label>
        <div className="captcha-row"><input type="hidden" name="captcha_id" value={captcha.id} />
          <input key={captcha.id} id="register-captcha" name="captcha" required />
          <CaptchaRefresh src={captcha.url} onRefresh={() => void refreshCaptcha().catch(showError)} />
        </div>
      </div>}
      <div className="page-actions ip-registration-actions" ref={actions}>
        <button type="submit" className="btn primary" disabled={busy || (!!discovery.features.open_captcha && !captcha)}>{t('登记访问 IP')}</button>
        {onClose && <button type="button" className="btn" onClick={onClose}>{t('返回控制台')}</button>}
        {loginURL && <a className="btn" href={loginURL}>{t('返回控制台')}</a>}
      </div>
    </form>
    <p role="status">{feedback && [feedback.message && t(feedback.message), feedback.ip, feedback.until].filter(Boolean).join(' · ')}</p>
  </section></main>;
}

export function StandaloneIPRegistration() {
  const { t } = useI18n();
  type Options = { open_captcha: boolean; login_url: string; ip: string };
  const [theme, setTheme] = useState<'light' | 'dark'>(() => localStorage.getItem('nps-theme') === 'dark' ? 'dark' : 'light');
  const [options, setOptions] = useState<Options>();
  const [error, setError] = useState('');
  const base = baseFromLocation();
  useEffect(() => {
    void request<Options>(base + '/api/v1/ip/register/options').then(setOptions).catch(error => setError(error.message));
  }, [base]);
  useEffect(() => {
    document.documentElement.dataset.theme = theme;
    localStorage.setItem('nps-theme', theme);
  }, [theme]);
  return options ? <IPRegistration discovery={{
    routes: { ip_register: base + '/ip/register', captcha_new: base + '/captcha/new' },
    features: options,
  }} loginURL={options.login_url} initialIP={options.ip} theme={theme}
    onThemeChange={() => setTheme(value => value === 'dark' ? 'light' : 'dark')} /> : <p role="status">{t(error)}</p>;
}
