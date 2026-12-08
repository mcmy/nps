import { Ban, Cable, ChevronRight, CircleGauge, CircleHelp, Globe2, KeyRound, Languages, LogOut, Menu, Moon, Network, RefreshCw, RotateCcw, ServerCog, Settings, Sun, X, type LucideIcon } from 'lucide-react';
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { actionMap, getDiscovery, request } from '../lib/api';
import { resourceSpecs } from '../lib/resources';
import { I18nProvider, useI18n } from '../lib/i18n';
import type { Discovery, PageKey } from '../lib/types';
import AuthScreen from './AuthScreen';
import Dashboard from './Dashboard';
import { BanList } from './SettingsPage';
import SecurityKeys from './SecurityKeys';
import ResourcePage, { type ResourceWorkspace } from './ResourcePage';
import { GlobalSettings, InstallCommands } from './SystemControls';
import { Toasts, type ToastItem } from './Overlay';

const pageInfo: Record<PageKey, { label: string; icon: LucideIcon }> = {
  dashboard: { label: '运行概览', icon: CircleGauge }, clients: { label: '客户端', icon: Cable }, tunnels: { label: '隧道', icon: Network },
  hosts: { label: '域名代理', icon: Globe2 }, settings: { label: '全局设置', icon: Settings },
  security: { label: '安全密钥', icon: KeyRound },
  bans: { label: '封禁列表', icon: Ban },
};

export default function App() {
  return <I18nProvider><AppContent /></I18nProvider>;
}

function AppContent() {
  const { language, setLanguage, t } = useI18n();
  const [discovery, setDiscovery] = useState<Discovery | null>(null);
  const [error, setError] = useState('');
  const [page, setPage] = useState<PageKey>(hashPage);
  const [openPages, setOpenPages] = useState<PageKey[]>(() => [hashPage()]);
  const [views, setViews] = useState<ResourceWorkspace[]>([]);
  const [selected, setSelected] = useState<string>(hashPage);
  const strip = useRef<HTMLElement>(null);
  const scrollPositions = useRef(new Map<string, number>());
  const [showInstall, setShowInstall] = useState(false);
  const [mobileOpen, setMobileOpen] = useState(false);
  const [toasts, setToasts] = useState<ToastItem[]>([]);
  const [theme, setTheme] = useState<'light' | 'dark'>(() => typeof localStorage !== 'undefined' && localStorage.getItem('nps-theme') === 'dark' ? 'dark' : 'light');
  const notify = useCallback((message: string, type: 'success' | 'error' = 'success') => { const id = Date.now() + Math.random(); setToasts(items => [...items, { id, message, type }]); window.setTimeout(() => setToasts(items => items.filter(item => item.id !== id)), type === 'error' ? 5200 : 2600); }, []);
  const load = useCallback(async () => { try { setError(''); setDiscovery(await getDiscovery()); } catch (cause) { setError((cause as Error).message); } }, []);
  useEffect(() => { void load(); }, [load]);
  const selectPage = useCallback((key: PageKey, tab: string = key) => {
    setOpenPages(current => current.includes(key) ? current : [...current, key]);
    setPage(key);
    setSelected(tab);
    setShowInstall(false);
    if (hashPage() !== key) window.history.pushState(null, '', '#/' + key);
  }, []);
  useEffect(() => {
    const handler = () => selectPage(hashPage());
    window.addEventListener('hashchange', handler);
    return () => window.removeEventListener('hashchange', handler);
  }, [selectPage]);
  useEffect(() => {
    const bar = strip.current;
    const tab = bar?.querySelector<HTMLElement>('[aria-selected="true"]');
    if (bar && tab) {
      tab.focus({ preventScroll: true });
      const area = bar.getBoundingClientRect();
      const selectedArea = (tab.closest('.workspace-tab') ?? tab).getBoundingClientRect();
      if (selectedArea.left < area.left) bar.scrollLeft += selectedArea.left - area.left - 8;
      if (selectedArea.right > area.right) bar.scrollLeft += selectedArea.right - area.right + 8;
    }
  }, [selected, showInstall]);
  useLayoutEffect(() => {
    const key = showInstall ? 'help' : selected;
    window.scrollTo(0, scrollPositions.current.get(key) ?? 0);
    function rememberPosition() { scrollPositions.current.set(key, window.scrollY); }
    window.addEventListener('scroll', rememberPosition, { passive: true });
    return () => window.removeEventListener('scroll', rememberPosition);
  }, [selected, showInstall]);
  useEffect(() => { document.documentElement.dataset.theme = theme; localStorage.setItem('nps-theme', theme); document.querySelector('meta[name="theme-color"]')?.setAttribute('content', theme === 'dark' ? '#10171a' : '#f3f6f8'); }, [theme]);

  const actions = useMemo(() => discovery ? actionMap(discovery) : new Map(), [discovery]);
  const pages = useMemo(() => {
    if (!discovery?.session.authenticated) return [] as PageKey[];
    const available: PageKey[] = [];
    if (managementPage(discovery, 'index', 'index')) available.push('dashboard');
    if (actions.has('clients:list')) available.push('clients'); if (actions.has('tunnels:list')) available.push('tunnels'); if (actions.has('hosts:list')) available.push('hosts');
    if (discovery.routes.passkeys) available.push('security');
    if (discovery.pages.some(page => page.controller === 'global' && page.action === 'index')) available.push('settings'); if (actions.has('security_bans:list')) available.push('bans');
    return available;
  }, [actions, discovery]);
  useEffect(() => { if (pages.length && !pages.includes(page)) selectPage(pages[0]); }, [pages, page, selectPage]);

  function openView(view: ResourceWorkspace) {
    setViews(current => current.some(item => item.key === view.key) ? current : [...current, view]);
    selectPage(view.page, view.key);
  }

  function closeView(view: ResourceWorkspace) {
    scrollPositions.current.delete(view.key);
    setViews(current => current.filter(item => item.key !== view.key));
    setSelected(current => current === view.key ? view.page : current);
  }

  if (!discovery && !error) return <div className="boot-screen"><RefreshCw className="boot-mark" /></div>;
  if (error || !discovery) return <div className="boot-screen"><div className="error-panel"><ServerCog /><h2>{t('无法连接管理服务')}</h2><p>{error || t('服务返回了无效配置')}</p><button className="btn primary" onClick={() => void load()}><RefreshCw />{t('重试')}</button></div></div>;
  if (!discovery.session.authenticated) return <><AuthScreen discovery={discovery} theme={theme} onThemeChange={() => setTheme(theme === 'light' ? 'dark' : 'light')} notify={notify} onAuthenticated={() => void load()} /><Toasts items={toasts} dismiss={id => setToasts(items => items.filter(item => item.id !== id))} /></>;

  async function logout() {
    try {
      await request(discovery!.routes.logout, { method: 'POST' });
      setShowInstall(false);
      setOpenPages([page]);
      setViews([]);
      setSelected(page);
      scrollPositions.current.clear();
      await load();
    } catch (cause) {
      notify((cause as Error).message, 'error');
    }
  }
  const currentInfo = pageInfo[page];
  return <div className="app-shell">{mobileOpen && <div className="sidebar-scrim" onClick={() => setMobileOpen(false)} />}
    <aside className={`sidebar ${mobileOpen ? 'open' : ''}`}><div className="sidebar-brand"><div className="brand-mark">N</div><div><div className="brand-name">{discovery.app.name}</div><small>{discovery.app.version || 'Management'}</small></div></div>
      <div className="nav-label">{t('控制台')}</div><nav className="nav-list">{pages.map(key => { const info = pageInfo[key]; const Icon = info.icon; return <button key={key} className={`nav-item ${key === page ? 'active' : ''}`} onClick={() => { selectPage(key); setMobileOpen(false); }}><Icon />{t(info.label)}{key === page && <ChevronRight size={14} style={{ marginLeft: 'auto' }} />}</button>; })}</nav>
      <div className="sidebar-foot"><div className="identity"><strong>{discovery.session.username || t('已认证用户')}</strong><span>{discovery.session.is_admin ? t('系统管理员') : discovery.session.kind || t('用户')}</span></div></div>
    </aside>
    <main className="main"><header className="topbar"><button className="icon-btn mobile-menu" onClick={() => setMobileOpen(true)} aria-label={t('打开菜单')}><Menu /></button><span className="topbar-title">{currentInfo && t(currentInfo.label)}</span><div className="topbar-actions">
      <button className="icon-btn" type="button" onClick={() => setShowInstall(true)} title={t('帮助')} aria-label={t('帮助')}><CircleHelp /></button>
      <button className="icon-btn" onClick={() => setLanguage(language === 'zh' ? 'en' : 'zh')} title={language === 'zh' ? 'English' : '中文'} aria-label={t('切换语言')}><Languages /></button>
      <button className="icon-btn" title={t('恢复默认页面设置')} aria-label={t('恢复默认页面设置')} onClick={() => {
        if (!window.confirm(t('恢复默认页面设置'))) return;
        for (const name of ['clients', 'tunnels', 'hosts']) localStorage.removeItem('nps-columns-' + name);
        history.replaceState(null, '', '#/' + page);
        window.location.reload();
      }}><RotateCcw /></button>
      <button className="icon-btn" onClick={() => setTheme(theme === 'light' ? 'dark' : 'light')} title={t('切换主题')} aria-label={t('切换主题')}>{theme === 'light' ? <Moon /> : <Sun />}</button>
      <button className="icon-btn" onClick={() => void logout()} title={t('退出登录')} aria-label={t('退出登录')}><LogOut /></button>
    </div></header>
    <nav className="tabs workspace-tabs" aria-label={t('工作区')} ref={strip}>
      <div role="tablist" className="workspace-tab-list" aria-label={t('工作区')} onKeyDown={event => {
        if (!['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(event.key)) return;
        const tabs = Array.from(event.currentTarget.querySelectorAll<HTMLButtonElement>('[role="tab"]'));
        const index = tabs.indexOf(event.target as HTMLButtonElement);
        if (index < 0) return;
        event.preventDefault();
        const next = event.key === 'Home' ? 0 : event.key === 'End' ? tabs.length - 1 : (index + (event.key === 'ArrowLeft' ? -1 : 1) + tabs.length) % tabs.length;
        tabs[next]?.focus();
        tabs[next]?.click();
      }}>
        {openPages.filter(key => pages.includes(key)).map(key => <button key={key} className={`tab ${!showInstall && selected === key ? 'active' : ''}`}
          role="tab" id={`tab-${key}`} aria-controls={`panel-${key}`} aria-selected={!showInstall && selected === key} tabIndex={selected === key ? 0 : -1} onClick={() => selectPage(key)}>{t(pageInfo[key].label)}</button>)}
        {views.filter(view => pages.includes(view.page)).map(view => {
          const active = !showInstall && selected === view.key;
          const title = t(view.label) + ' · ' + t(pageInfo[view.page].label) + (view.itemID ? ' #' + view.itemID : '');
          return <div className={`workspace-tab ${active ? 'active' : ''}`} key={view.key}>
            <button role="tab" id={`tab-${view.key}`} aria-controls={`panel-${view.key}`} aria-selected={active} tabIndex={selected === view.key ? 0 : -1} className="tab" onClick={() => selectPage(view.page, view.key)}>{title}</button>
            <button className="workspace-close" type="button" aria-label={`${t('关闭')} ${title}`} onClick={() => closeView(view)}><X size={14} /></button>
          </div>;
        })}
      </div>
    </nav>
    <section className="content">
      {showInstall && <InstallCommands discovery={discovery} notify={notify} onClose={() => setShowInstall(false)} />}
      {openPages.filter(key => pages.includes(key)).map(key => <div key={key} hidden={showInstall || page !== key}>
        {key === 'clients' || key === 'tunnels' || key === 'hosts'
          ? <ResourcePage discovery={discovery} actions={actions} spec={resourceSpecs[key]} notify={notify} pageActive={!showInstall && page === key}
              selectedView={selected} views={views.filter(view => view.page === key)} onOpen={openView} onClose={closeView} />
          : <div role="tabpanel" id={`panel-${key}`} aria-labelledby={`tab-${key}`}>{renderPage(key, discovery, actions, notify, !showInstall && page === key)}</div>}
      </div>)}
    </section></main>
    <Toasts items={toasts} dismiss={id => setToasts(items => items.filter(item => item.id !== id))} />
  </div>;
}

function renderPage(page: PageKey, discovery: Discovery, actions: ReturnType<typeof actionMap>, notify: (message: string, type?: 'success' | 'error') => void, active: boolean) {
  if (page === 'security') return <SecurityKeys base={discovery.app.web_base_url} notify={notify} />;
  if (page === 'dashboard') return <Dashboard discovery={discovery} actions={actions} notify={notify} active={active} />;
  if (page === 'settings') return <GlobalSettings discovery={discovery} actions={actions} notify={notify} />;
  if (page === 'bans') return <BanList actions={actions} notify={notify} />;
  return null;
}
function managementPage(discovery: Discovery, controller: string, action: string) {
  return discovery.pages.some(entry => entry.controller === controller && entry.action === action);
}

function hashPage(): PageKey {
  const [page] = window.location.hash.replace(/^#\/?/, '').split('?');
  return pageInfo[page as PageKey] ? page as PageKey : 'dashboard';
}
export function navigate(page: PageKey, params: Record<string, string | number | undefined> = {}) {
  const query = new URLSearchParams();
  for (const [key, value] of Object.entries(params)) if (value !== undefined && String(value) !== '') query.set(key, String(value));
  const suffix = query.toString() ? `?${query.toString()}` : '';
  window.location.hash = `/${page}${suffix}`;
}
