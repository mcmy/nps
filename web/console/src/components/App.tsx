import { ArrowUp, Ban, Cable, ChevronRight, CircleGauge, CircleHelp, Globe2, KeyRound, Languages, LogOut, Menu, Moon, Network, RefreshCw, RotateCcw, ServerCog, Info, Settings, Sun, type LucideIcon } from 'lucide-react';
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { actionMap, getDiscovery, request, versionNotice } from '../lib/api';
import { canDiscardDraft, hasDraft } from '../lib/draft';
import { resourceSpecs } from '../lib/resources';
import { I18nProvider, useI18n } from '../lib/i18n';
import type { Discovery, PageKey } from '../lib/types';
import AuthScreen from './AuthScreen';
import Dashboard from './Dashboard';
import { BanList } from './SettingsPage';
import SecurityKeys from './SecurityKeys';
import ResourcePage from './ResourcePage';
import { GlobalSettings, InstallCommands } from './SystemControls';
import { ConfirmDialog, Drawer, Toasts, type ToastItem } from './Overlay';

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
  const historyIndex = useRef(Number(history.state?.consoleIndex) || 0);
  const restoringHistory = useRef(false);
  const [newVersion, setNewVersion] = useState('');
  const [pageRevision, setPageRevision] = useState(0);
  const [collapsed, setCollapsed] = useState(() => localStorage.getItem('nps-sidebar-collapsed') === 'true');
  const [scrolled, setScrolled] = useState(false);
  const [showContract, setShowContract] = useState(false);
  const [showInstall, setShowInstall] = useState(false);
  const [mobileOpen, setMobileOpen] = useState(false);
  const menuTrigger = useRef<HTMLButtonElement>(null);
  const sidebar = useRef<HTMLElement>(null);
  const main = useRef<HTMLElement>(null);
  const wasMobileOpen = useRef(false);
  const [confirmReset, setConfirmReset] = useState(false);
  const [toasts, setToasts] = useState<ToastItem[]>([]);
  const [theme, setTheme] = useState<'light' | 'dark'>(() => typeof localStorage !== 'undefined' && localStorage.getItem('nps-theme') === 'dark' ? 'dark' : 'light');
  const notify = useCallback((message: string, type: 'success' | 'error' = 'success') => { const id = Date.now() + Math.random(); setToasts(items => [...items, { id, message, type }]); window.setTimeout(() => setToasts(items => items.filter(item => item.id !== id)), type === 'error' ? 5200 : 2600); }, []);
  const load = useCallback(async () => { try { setError(''); setDiscovery(await getDiscovery()); } catch (cause) { setError((cause as Error).message); } }, []);
  useEffect(() => {
    const changed = (event: Event) => setNewVersion((event as CustomEvent<string>).detail);
    window.addEventListener(versionNotice, changed);
    void load();
    return () => window.removeEventListener(versionNotice, changed);
  }, [load]);
  useEffect(() => {
    const trackScroll = () => setScrolled(window.scrollY > 400);
    trackScroll();
    window.addEventListener('scroll', trackScroll, { passive: true });
    return () => window.removeEventListener('scroll', trackScroll);
  }, []);
  useEffect(() => { localStorage.setItem('nps-sidebar-collapsed', String(collapsed)); }, [collapsed]);
  const selectPage = useCallback((key: PageKey) => {
    setPage(key);
    setShowInstall(false);
    if (hashPage() !== key) {
      historyIndex.current++;
      history.pushState({ consoleIndex: historyIndex.current }, '', '#/' + key);
    }
  }, []);
  useEffect(() => {
    history.replaceState({ ...history.state, consoleIndex: historyIndex.current }, '');
    const handler = (event: HashChangeEvent) => {
      if (restoringHistory.current) {
        restoringHistory.current = false;
        event.stopImmediatePropagation();
        return;
      }
      const destination = history.state?.consoleIndex;
      if (hasDraft()) {
        if (!canDiscardDraft()) {
          if (typeof destination === 'number' && destination !== historyIndex.current) {
            restoringHistory.current = true;
            history.go(historyIndex.current - destination);
          } else history.replaceState({ ...history.state, consoleIndex: historyIndex.current }, '', event.oldURL);
          event.stopImmediatePropagation();
          return;
        }
        setPageRevision(value => value + 1);
      }
      historyIndex.current = typeof destination === 'number' ? destination : historyIndex.current + 1;
      history.replaceState({ ...history.state, consoleIndex: historyIndex.current }, '');
      selectPage(hashPage());
    };
    window.addEventListener('hashchange', handler, true);
    return () => window.removeEventListener('hashchange', handler, true);
  }, [selectPage]);
  useEffect(() => { window.scrollTo(0, 0); }, [page, showInstall]);
  useLayoutEffect(() => {
    if (!mobileOpen) {
      if (!wasMobileOpen.current) return;
      wasMobileOpen.current = false;
      const frame = window.requestAnimationFrame(() => menuTrigger.current?.focus({ preventScroll: true }));
      return () => window.cancelAnimationFrame(frame);
    }
    if (!main.current) return;
    wasMobileOpen.current = true;
    const background = main.current;
    const compact = window.matchMedia('(max-width: 820px)');
    const resize = () => { if (!compact.matches) setMobileOpen(false); };
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') setMobileOpen(false);
    };
    background.inert = true;
    // Wait for the sidebar's visibility and the main area's inert state to take effect.
    const frame = window.requestAnimationFrame(() => {
      const nav = sidebar.current;
      if (nav?.contains(document.activeElement)) return;
      (nav?.querySelector<HTMLElement>('.nav-item.active') ??
        nav?.querySelector<HTMLElement>('.nav-item'))?.focus({ preventScroll: true });
    });
    compact.addEventListener('change', resize);
    window.addEventListener('keydown', onKey);
    return () => {
      window.cancelAnimationFrame(frame);
      background.inert = false;
      compact.removeEventListener('change', resize);
      window.removeEventListener('keydown', onKey);
    };
  }, [mobileOpen]);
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

  if (!discovery && !error) return <div className="boot-screen"><RefreshCw className="boot-mark" /></div>;
  if (error || !discovery) return <div className="boot-screen">
    <div className="error-panel">
      <ServerCog aria-hidden="true" />
      <h2>{t('无法连接管理服务')}</h2>
      <p>{t(error || '服务返回了无效配置')}</p>
      <button type="button" className="btn primary" onClick={() => void load()}>
        <RefreshCw aria-hidden="true" />{t('重试')}
      </button>
    </div>
  </div>;
  if (!discovery.session.authenticated) return <><AuthScreen discovery={discovery} theme={theme} onThemeChange={() => setTheme(theme === 'light' ? 'dark' : 'light')} notify={notify} onAuthenticated={() => void load()} /><Toasts items={toasts} dismiss={id => setToasts(items => items.filter(item => item.id !== id))} /></>;

  async function logout() {
    if (!canDiscardDraft()) return;
    try {
      await request(discovery!.routes.logout, { method: 'POST' });
      setShowInstall(false);
      await load();
    } catch (cause) {
      notify((cause as Error).message, 'error');
    }
  }
  const currentInfo = pageInfo[page];
  return <div className={`app-shell ${collapsed ? 'sidebar-collapsed' : ''}`}>{mobileOpen && <div className="sidebar-scrim" onClick={() => setMobileOpen(false)} />}
    <aside id="console-sidebar" ref={sidebar} className={`sidebar ${mobileOpen ? 'open' : ''}`}><div className="sidebar-brand"><div className="brand-mark">N</div><div><div className="brand-name">{discovery.app.name}</div><small>{discovery.app.version || 'Management'}</small></div></div>
      <div className="nav-label">{t('控制台')}</div><nav className="nav-list">{pages.map(key => { const info = pageInfo[key]; const Icon = info.icon; return <button key={key} aria-current={key === page ? 'page' : undefined} className={`nav-item ${key === page ? 'active' : ''}`} aria-label={t(info.label)} title={collapsed ? t(info.label) : undefined} onClick={() => { if (key !== page || showInstall) { if (!canDiscardDraft()) return; selectPage(key); } setMobileOpen(false); }}><Icon /><span>{t(info.label)}</span>{key === page && <ChevronRight size={14} style={{ marginLeft: 'auto' }} />}</button>; })}
        <button type="button" className="nav-item" title={t('安装命令')} aria-label={t('安装命令')}
          onClick={() => { if (canDiscardDraft()) { setShowInstall(true); setMobileOpen(false); } }}><CircleHelp /><span>{t('安装命令')}</span></button>
      </nav>
      <div className="sidebar-foot"><div className="identity"><strong>{discovery.session.username || t('已认证用户')}</strong><span>{discovery.session.is_admin ? t('系统管理员') : discovery.session.kind || t('用户')}</span></div></div>
    </aside>
    <main className="main" ref={main}><header className="topbar"><button className="icon-btn mobile-menu" ref={menuTrigger} onClick={() => setMobileOpen(true)} aria-label={t('打开菜单')} aria-controls="console-sidebar" aria-expanded={mobileOpen}><Menu /></button><button className="icon-btn desktop-menu" type="button" onClick={() => setCollapsed(value => !value)}
      aria-label={t(collapsed ? '展开菜单' : '折叠菜单')} aria-controls="console-sidebar" aria-expanded={!collapsed}><Menu /></button><span className="topbar-title">{currentInfo && t(currentInfo.label)}</span><div className="topbar-actions">
      <button className="icon-btn" type="button" onClick={() => { if (canDiscardDraft()) setShowInstall(true); }} title={t('帮助')} aria-label={t('帮助')}><CircleHelp /></button>
      <button className="icon-btn" type="button" onClick={() => setShowContract(true)}
        title={t('管理接口信息')} aria-label={t('管理接口信息')}><Info /></button>
      <button className="icon-btn" onClick={() => setLanguage(language === 'zh' ? 'en' : 'zh')} title={language === 'zh' ? 'English' : '中文'} aria-label={t('切换语言')}><Languages /></button>
      <button className="icon-btn" title={t('恢复默认页面设置')} aria-label={t('恢复默认页面设置')} onClick={() => setConfirmReset(true)}><RotateCcw /></button>
      <button className="icon-btn" onClick={() => setTheme(theme === 'light' ? 'dark' : 'light')} title={t('切换主题')} aria-label={t('切换主题')}>{theme === 'light' ? <Moon /> : <Sun />}</button>
      <button className="icon-btn" onClick={() => void logout()} title={t('退出登录')} aria-label={t('退出登录')}><LogOut /></button>
    </div></header>
    {newVersion && <div className="version-notice" role="status">
      <span>{t('服务端版本已变化，请刷新页面。')} <b>{newVersion}</b></span>
      <button className="btn" type="button" onClick={() => window.location.reload()}><RefreshCw />{t('刷新')}</button>
    </div>}
    <section className="content">
      {showInstall ? <InstallCommands discovery={discovery} notify={notify} onClose={() => setShowInstall(false)} />
        : pages.includes(page) && <div key={page + pageRevision}>{renderPage(page, discovery, actions, notify)}</div>}
    </section></main>
    {scrolled && <button className="btn back-to-top" type="button" onClick={() => window.scrollTo({ top: 0, behavior: 'smooth' })}
      aria-label={t('返回顶部')}><ArrowUp /></button>}
    {showContract && <Drawer title={t('管理接口信息')} onClose={() => setShowContract(false)}
      footer={<button className="btn" onClick={() => setShowContract(false)}>{t('关闭')}</button>}>
      <dl className="detail-grid">
        <div><dt>{t('版本')}</dt><dd>{discovery.app.version}</dd></div>
        <div><dt>{t('管理接口路径')}</dt><dd><code>{discovery.routes.management_api_base || discovery.routes.api_base}</code></dd></div>
        <div><dt>{t('可见页面')}</dt><dd>{pages.length + 1}</dd></div>
        <div><dt>{t('可用接口操作')}</dt><dd>{discovery.actionCount}</dd></div>
      </dl>
      <h3>{t('可见页面')}</h3>
      <ul className="contract-pages">{pages.map(key => <li key={key}>
        <button className="btn" onClick={() => { if (canDiscardDraft()) { selectPage(key); setShowContract(false); } }}>{t(pageInfo[key].label)}</button>
      </li>)}<li><button className="btn" onClick={() => { if (canDiscardDraft()) { setShowInstall(true); setShowContract(false); } }}>{t('安装命令')}</button></li></ul>
    </Drawer>}
    {confirmReset && <ConfirmDialog title={t('恢复默认页面设置')} message={t('恢复默认显示列并清除当前页面的筛选和分页设置。')} danger={false}
      onCancel={() => setConfirmReset(false)} onConfirm={() => {
        if (!canDiscardDraft()) return;
        for (const name of ['clients', 'tunnels', 'hosts', 'bans']) localStorage.removeItem('nps-columns-' + name);
        history.replaceState(history.state, '', '#/' + page);
        window.location.reload();
      }} />}
    <Toasts items={toasts} dismiss={id => setToasts(items => items.filter(item => item.id !== id))} />
  </div>;
}

function renderPage(page: PageKey, discovery: Discovery, actions: ReturnType<typeof actionMap>, notify: (message: string, type?: 'success' | 'error') => void) {
  if (page === 'security') return <SecurityKeys base={discovery.app.web_base_url} notify={notify} />;
  if (page === 'dashboard') return <Dashboard discovery={discovery} actions={actions} notify={notify} />;
  if (page === 'settings') return <GlobalSettings discovery={discovery} actions={actions} notify={notify} />;
  if (page === 'bans') return <BanList actions={actions} notify={notify} />;
  return <ResourcePage discovery={discovery} actions={actions} spec={resourceSpecs[page]} notify={notify} />;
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
