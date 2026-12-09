import { Languages, LoaderCircle, Moon, Sun } from 'lucide-react';
import { useCallback, useEffect, useRef, useState, type FormEvent } from 'react';
import { loginForm, request, submitLogin } from '../lib/api';
import { keyError, passkeyModule, passkeysAvailable } from '../lib/passkey';
import { useI18n } from '../lib/i18n';
import IPRegistration from './IPRegistration';
import type { Discovery } from '../lib/types';

export default function AuthScreen({ discovery, theme, onThemeChange, onAuthenticated, notify }: { discovery: Discovery; theme: 'light' | 'dark'; onThemeChange: () => void; onAuthenticated: () => void; notify: (message: string, type?: 'success' | 'error') => void }) {
  const { language, setLanguage, t } = useI18n();
  const [view, setView] = useState<'login' | 'register'>('login');
  const [showIPRegistration, setShowIPRegistration] = useState(window.location.hash === '#/ip-register');
  const [meta, setMeta] = useState<Record<string, any> | null>(null);
  const [captcha, setCaptcha] = useState<{ id: string; url: string } | null>(null);
  const lastAttempt = useRef(0);
  const challenge = useRef(0);
  const [busy, setBusy] = useState(false);
  const refreshCaptcha = useCallback(async () => {
    if (discovery.features.open_captcha) {
      setCaptcha(await request(discovery.routes.captcha_new));
    }
  }, [discovery]);
  const initialize = useCallback(async () => {
    setMeta(null);
    try {
      const options = await loginForm(discovery, view === 'register');
      await refreshCaptcha();
      setMeta(options);
    } catch (error) { notify((error as Error).message, 'error'); }
  }, [discovery, view, refreshCaptcha, notify]);
  useEffect(() => { void initialize(); }, [initialize]);

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!meta) return;
    const values = Object.fromEntries(new FormData(event.currentTarget));
    setBusy(true);
    try {
      await submitLogin(lastAttempt, challenge, discovery, meta, values, captcha, view === 'register');
      if (view === 'register') {
        notify(t('注册成功，请登录'));
        setView('login');
        return;
      }
      onAuthenticated();
    } catch (error) {
      notify((error as Error).message, 'error');
      await initialize();
    } finally { setBusy(false); }
  }

  async function signInWithPasskey() {
    setBusy(true);
    try {
      const base = discovery.app.web_base_url;
      await (await passkeyModule(base)).usePasskey(base, false);
      onAuthenticated();
    } catch (error) { notify(t(keyError(error)), 'error'); }
    finally { setBusy(false); }
  }

  if (showIPRegistration) return <IPRegistration discovery={discovery} theme={theme} onThemeChange={onThemeChange} onClose={() => setShowIPRegistration(false)} />;

  return <main className="auth-screen"><div className="auth-tools"><button className="icon-btn" onClick={() => setLanguage(language === 'zh' ? 'en' : 'zh')} title={language === 'zh' ? 'English' : '中文'} aria-label={t('切换语言')}><Languages /></button><button className="icon-btn" onClick={onThemeChange} title={t('切换主题')} aria-label={t('切换主题')}>{theme === 'light' ? <Moon /> : <Sun />}</button></div><section className="auth-panel"><div className="brand-lockup"><div className="brand-mark">N</div><div><div className="brand-name">{discovery.app.name || 'NPS'}</div></div></div>
    <h2>{t(view === 'login' ? '登录控制台' : '创建账号')}</h2><p>{t(view === 'login' ? '使用管理账号登录控制台' : '注册后将自动分配可用的客户端资源')}</p>
    {meta?.setup_required && <p role="alert">{t('请先在 nps.conf 配置管理员用户名和凭据')}</p>}
    <form onSubmit={submit} className="form-grid">
      <div className="field full"><label htmlFor="auth-username">{t('用户名')}</label><input id="auth-username" name="username" required autoFocus autoComplete="username" /></div><div className="field full"><label htmlFor="auth-password">{t('密码')}</label><input id="auth-password" name="password" type="password" required={view === 'register'} autoComplete={view === 'login' ? 'current-password' : 'new-password'} /></div>{view === 'login' && <div className="field full"><label htmlFor="auth-totp">{t('一次性验证码')}</label><input id="auth-totp" name="totp" inputMode="numeric" autoComplete="one-time-code" placeholder={t('未启用可留空')} /></div>}
      {captcha && <div className="field full"><label htmlFor="captcha-answer">{t('图形验证码')}</label><div className="captcha-row"><input key={captcha.id} id="captcha-answer" name="captcha_answer" required={view === 'register'} autoComplete="off" /><button type="button" className="captcha-refresh" onClick={() => void refreshCaptcha().catch(error => notify(error.message, 'error'))} title={t('换一张')}><img className="captcha-image" src={`${captcha.url}?_=${captcha.id}`} alt={t('验证码')} width="80" height="36" /></button></div></div>}
      <div className="field full"><button className="btn primary" style={{ width: '100%', minHeight: 42 }} disabled={busy || !meta} type="submit">{busy ? <><LoaderCircle className="boot-mark" style={{ width: 16, height: 16 }} />{t('处理中…')}</> : t(view === 'login' ? '登录' : '注册')}</button></div>
    </form>
    {discovery.features.allow_user_register && <button className="btn" style={{ width: '100%', marginTop: 10, borderColor: 'transparent', background: 'transparent' }} onClick={() => setView(view === 'login' ? 'register' : 'login')}>{t(view === 'login' ? '没有账号？立即注册' : '已有账号？返回登录')}</button>}
    {view === 'login' && discovery.routes.passkeys && passkeysAvailable() &&
      <button type="button" className="btn passkey-login" disabled={busy} onClick={() => void signInWithPasskey()}>{t('使用安全密钥登录')}</button>}
    <div className="auth-links">
      <button type="button" className="link-btn" onClick={() => setShowIPRegistration(true)}>{t('登记访问 IP')}</button>
    </div>
  </section></main>;
}
