import React, { Suspense, lazy, useCallback, useEffect, useState } from 'react';
import {
  Activity,
  BarChart3,
  Bell,
  BookOpen,
  Bot,
  Cable,
  Cpu,
  Home,
  KeyRound,
  LayoutDashboard,
  ListTodo,
  LogOut,
  Menu,
  Search,
  Settings,
  Shield,
  Sliders,
  Smartphone,
  Users,
  X,
} from 'lucide-react';
import { BrandLogo } from './components/BrandLogo';
import { ErrorBoundary } from './components/ErrorBoundary';
import { FloatingAssistant, type AssistantMode } from './components/FloatingAssistant';
import { AuthFlow, type AuthUser } from './views/AuthFlow';
import { apiRequest, setAuthToken } from './lib/api';
import { usePlatformWebSocket } from './lib/useWebSocket';
import type { DashboardSummary } from '../packages/shared-types/index.ts';

// Code-split heavy section views for fast LCP and minimal initial bundle
const DashboardView = lazy(() => import('./views/DashboardView').then((m) => ({ default: m.DashboardView })));
const AccountCenterView = lazy(() =>
  import('./views/AccountCenterView').then((m) => ({ default: m.AccountCenterView }))
);
const TaskCenterView = lazy(() => import('./views/TaskCenterView').then((m) => ({ default: m.TaskCenterView })));
const TrainingCenterView = lazy(() =>
  import('./views/TrainingCenterView').then((m) => ({ default: m.TrainingCenterView }))
);
const PermissionCenterView = lazy(() =>
  import('./views/PermissionCenterView').then((m) => ({ default: m.PermissionCenterView }))
);
const ConnectorView = lazy(() =>
  import('./views/ConnectorView').then((m) => ({ default: m.ConnectorView }))
);
const TaskProvidersView = lazy(() =>
  import('./views/TaskProvidersView').then((m) => ({ default: m.TaskProvidersView }))
);
const AiKeysPoolView = lazy(() =>
  import('./views/AiKeysPoolView').then((m) => ({ default: m.AiKeysPoolView }))
);
const AnalyticsView = lazy(() => import('./views/AnalyticsView').then((m) => ({ default: m.AnalyticsView })));
const NotificationsView = lazy(() =>
  import('./views/NotificationsAndLogsView').then((m) => ({ default: m.NotificationsView }))
);
const SecurityLogsView = lazy(() =>
  import('./views/NotificationsAndLogsView').then((m) => ({ default: m.SecurityLogsView }))
);
const AssistantHubView = lazy(() =>
  import('./views/AssistantHubView').then((m) => ({ default: m.AssistantHubView }))
);
const SettingsView = lazy(() => import('./views/SettingsView').then((m) => ({ default: m.SettingsView })));

type NavSection =
  | 'dashboard'
  | 'accounts'
  | 'tasks'
  | 'providers'
  | 'ai-keys'
  | 'training'
  | 'permissions'
  | 'connector'
  | 'analytics'
  | 'library'
  | 'notifications'
  | 'assistant'
  | 'settings'
  | 'security';

const NAV_ITEMS: Array<{ id: NavSection; label: string; icon: React.ComponentType<{ className?: string }> }> = [
  { id: 'dashboard', label: 'Dashboard', icon: LayoutDashboard },
  { id: 'accounts', label: 'Account Center', icon: Users },
  { id: 'tasks', label: 'Task Center', icon: ListTodo },
  { id: 'providers', label: 'Task Providers', icon: KeyRound },
  { id: 'ai-keys', label: 'AI Keys & Credits', icon: Cpu },
  { id: 'training', label: 'Training Center', icon: Sliders },
  { id: 'permissions', label: 'Permission Center', icon: Shield },
  { id: 'connector', label: 'Connector Hub', icon: Cable },
  { id: 'analytics', label: 'Analytics & Reports', icon: BarChart3 },
  { id: 'library', label: 'Training Library', icon: BookOpen },
  { id: 'notifications', label: 'Notifications', icon: Bell },
  { id: 'assistant', label: 'AI Assistant', icon: Bot },
  { id: 'settings', label: 'Settings', icon: Settings },
  { id: 'security', label: 'Security & Logs', icon: Activity },
];

export default function App() {
  const [authStatus, setAuthStatus] = useState<{ checked: boolean; needsSetup: boolean; hasEnvPasscode: boolean }>({
    checked: false,
    needsSetup: false,
    hasEnvPasscode: false,
  });
  const [user, setUser] = useState<AuthUser | null>(null);
  const [section, setSection] = useState<NavSection>('dashboard');
  const [selectedAccountId, setSelectedAccountId] = useState<string | null>(null);
  const [dashboard, setDashboard] = useState<DashboardSummary | null>(null);
  const [dashLoading, setDashLoading] = useState(false);
  const [range, setRange] = useState('30d');
  const [customDates, setCustomDates] = useState<{ from?: string; to?: string }>({});
  const [unreadCount, setUnreadCount] = useState(0);
  const [globalSearch, setGlobalSearch] = useState('');
  const [mobileMenuOpen, setMobileMenuOpen] = useState(false);
  const [assistantMode, setAssistantMode] = useState<AssistantMode>('closed');

  useEffect(() => {
    apiRequest<{ needsSetup: boolean; hasEnvPasscode: boolean }>('/api/auth/status')
      .then((res) => setAuthStatus({ checked: true, ...res }))
      .catch(() => setAuthStatus({ checked: true, needsSetup: false, hasEnvPasscode: false }));
  }, []);

  const loadDashboard = useCallback(async () => {
    if (!user) return;
    setDashLoading(true);
    try {
      const qs = new URLSearchParams({ range });
      if (range === 'custom' && customDates.from) qs.set('from', customDates.from);
      if (range === 'custom' && customDates.to) qs.set('to', customDates.to);
      const [dashRes, notifRes] = await Promise.all([
        apiRequest<DashboardSummary>(`/api/dashboard?${qs.toString()}`),
        apiRequest<{ unreadCount: number }>('/api/notifications'),
      ]);
      setDashboard(dashRes);
      setUnreadCount(notifRes.unreadCount);
    } finally {
      setDashLoading(false);
    }
  }, [user, range, customDates.from, customDates.to]);

  useEffect(() => {
    if (user) {
      loadDashboard();
    }
  }, [user, loadDashboard]);

  const { connected: wsConnected, androidOnline } = usePlatformWebSocket(Boolean(user), (msg) => {
    if (
      msg.event === 'task:created' ||
      msg.event === 'task:updated' ||
      msg.event === 'account:created' ||
      msg.event === 'account:updated' ||
      msg.event === 'delivery:ready' ||
      msg.event === 'provider:synced'
    ) {
      loadDashboard();
    }
  });

  const handleNavigate = (next: string, accountId?: string) => {
    const target = next as NavSection;
    setSection(target);
    if (accountId) setSelectedAccountId(accountId);
    setMobileMenuOpen(false);
  };

  const handleLogout = async () => {
    try {
      await apiRequest('/api/auth/logout', { method: 'POST' });
    } catch {
      // Clear local session regardless
    }
    setAuthToken(null);
    setUser(null);
    setDashboard(null);
  };

  if (!authStatus.checked) {
    return (
      <div className="min-h-screen obsidian-curves flex items-center justify-center text-white">
        <BrandLogo size={44} className="animate-pulse" />
      </div>
    );
  }

  if (!user) {
    return (
      <AuthFlow
        needsSetup={authStatus.needsSetup}
        hasEnvPasscode={authStatus.hasEnvPasscode}
        onAuthenticated={(u) => setUser(u)}
      />
    );
  }

  const currentLabel = NAV_ITEMS.find((i) => i.id === section)?.label || 'Dashboard';

  return (
    <div className="min-h-screen bg-[#0A0A0C] text-[#F5F5F7] flex flex-col lg:flex-row">
      {/* DESKTOP SIDEBAR (Matches Reference Image 2) */}
      <aside className="hidden lg:flex lg:w-64 lg:flex-col lg:fixed lg:inset-y-0 obsidian-curves border-r border-white/10 p-5 justify-between z-30">
        <div className="space-y-6">
          <div className="flex items-center gap-3 px-2">
            <BrandLogo size={30} />
            <div className="min-w-0">
              <div className="text-sm font-bold text-white leading-tight truncate">AI Automation</div>
              <div className="text-[11px] text-zinc-400 truncate">Automate · Train · Execute</div>
            </div>
          </div>

          <nav className="space-y-1">
            {NAV_ITEMS.map((item) => {
              const Icon = item.icon;
              const active = section === item.id;
              return (
                <button
                  key={item.id}
                  type="button"
                  onClick={() => handleNavigate(item.id)}
                  className={`w-full flex items-center justify-between px-3.5 py-2.5 rounded-xl text-xs font-medium transition-colors ${
                    active
                      ? 'bg-gradient-to-r from-white/15 to-white/5 text-white border border-white/15'
                      : 'text-zinc-400 hover:text-white hover:bg-white/[0.04]'
                  }`}
                >
                  <span className="flex items-center gap-3">
                    <Icon className="w-4 h-4 shrink-0" />
                    <span className="truncate">{item.label}</span>
                  </span>
                  {item.id === 'notifications' && unreadCount > 0 && (
                    <span className="text-[11px] font-mono text-white tabular-nums">{unreadCount}</span>
                  )}
                </button>
              );
            })}
          </nav>
        </div>

        {/* Real WebSocket & Android Agent Status */}
        <div className="rounded-2xl bg-white/[0.04] border border-white/10 p-3.5 flex items-center gap-3">
          <div className="w-8 h-8 rounded-xl bg-white/10 flex items-center justify-center shrink-0">
            <Smartphone className="w-4 h-4 text-white" />
          </div>
          <div className="min-w-0">
            <div className="flex items-center gap-1.5 text-xs font-semibold text-white">
              <span
                className={`w-2 h-2 rounded-full ${
                  androidOnline || dashboard?.androidConnected ? 'bg-emerald-400' : wsConnected ? 'bg-zinc-400' : 'bg-amber-400'
                }`}
              />
              <span>{androidOnline || dashboard?.androidConnected ? 'Connected' : wsConnected ? 'Cloud Synced' : 'Reconnecting'}</span>
            </div>
            <p className="text-[11px] text-zinc-400 truncate">
              {androidOnline || dashboard?.androidConnected ? 'Android Agent Online' : 'Android Companion Ready'}
            </p>
          </div>
        </div>
      </aside>

      {/* MOBILE TOP APP BAR (Compact 52px) */}
      <header className="lg:hidden sticky top-0 z-30 h-13 px-4 bg-[#0A0A0C]/90 backdrop-blur-md border-b border-white/10 flex items-center justify-between gap-2">
        <button
          type="button"
          onClick={() => setMobileMenuOpen(true)}
          aria-label="Open navigation menu"
          className="w-10 h-10 -ml-2 flex items-center justify-center rounded-xl text-white shrink-0"
        >
          <Menu className="w-5 h-5" />
        </button>
        <span className="text-sm font-semibold text-white truncate min-w-0">{currentLabel}</span>
        <div className="flex items-center gap-1 shrink-0 -mr-1">
          <button
            type="button"
            onClick={() => setAssistantMode((m) => (m === 'open' ? 'minimized' : 'open'))}
            aria-label="AI Assistant"
            title="Open or minimize AI Assistant"
            className="w-9 h-9 flex items-center justify-center rounded-xl text-zinc-200 hover:bg-white/10"
          >
            <Bot className="w-5 h-5" />
          </button>
          <button
            type="button"
            onClick={() => handleNavigate('notifications')}
            aria-label="Notifications"
            className="w-9 h-9 flex items-center justify-center rounded-xl text-white relative"
          >
            <Bell className="w-5 h-5" />
            {unreadCount > 0 && (
              <span className="absolute top-1.5 right-1.5 w-2 h-2 rounded-full bg-emerald-400" />
            )}
          </button>
        </div>
      </header>

      {/* MOBILE SLIDE-OVER NAVIGATION DRAWER */}
      {mobileMenuOpen && (
        <div className="lg:hidden fixed inset-0 z-50 bg-black/70 backdrop-blur-sm flex">
          <div className="w-72 max-w-[85vw] bg-[#0E1014] border-r border-white/10 p-5 flex flex-col justify-between">
            <div className="space-y-5 overflow-y-auto">
              <div className="flex items-center justify-between">
                <div className="flex items-center gap-2.5">
                  <BrandLogo size={24} />
                  <span className="text-sm font-bold text-white">AI Automation</span>
                </div>
                <button type="button" onClick={() => setMobileMenuOpen(false)} className="p-2 text-zinc-400">
                  <X className="w-5 h-5" />
                </button>
              </div>
              <nav className="space-y-1">
                {NAV_ITEMS.map((item) => {
                  const Icon = item.icon;
                  return (
                    <button
                      key={item.id}
                      type="button"
                      onClick={() => handleNavigate(item.id)}
                      className={`w-full flex items-center gap-3 px-3.5 py-3 rounded-xl text-xs font-medium min-h-[44px] ${
                        section === item.id ? 'bg-white text-black font-semibold' : 'text-zinc-300 hover:bg-white/5'
                      }`}
                    >
                      <Icon className="w-4 h-4 shrink-0" />
                      <span className="truncate">{item.label}</span>
                    </button>
                  );
                })}
              </nav>
            </div>
            <button
              type="button"
              onClick={handleLogout}
              className="mt-4 w-full h-11 rounded-xl border border-white/15 text-xs font-semibold text-zinc-300 flex items-center justify-center gap-2"
            >
              <LogOut className="w-4 h-4" />
              Sign Out
            </button>
          </div>
          <div className="flex-1" onClick={() => setMobileMenuOpen(false)} />
        </div>
      )}

      {/* MAIN WORKSPACE CONTAINER */}
      <div className="flex-1 lg:pl-64 flex flex-col min-w-0">
        {/* Desktop Top Header */}
        <header className="hidden lg:flex h-16 px-8 border-b border-white/10 bg-[#0A0A0C] items-center justify-between gap-6">
          <div className="relative flex-1 max-w-md">
            <Search className="w-4 h-4 text-zinc-500 absolute left-3.5 top-1/2 -translate-y-1/2" />
            <input
              type="text"
              value={globalSearch}
              onChange={(e) => setGlobalSearch(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter' && globalSearch.trim()) {
                  handleNavigate('tasks');
                }
              }}
              placeholder="Search accounts, tasks, or workflows..."
              className="w-full h-10 pl-10 pr-4 rounded-full bg-[#14161B] border border-white/10 text-xs text-white placeholder-zinc-500 focus:outline-none focus:border-white/30"
            />
          </div>

          <div className="flex items-center gap-3 shrink-0">
            <button
              type="button"
              onClick={() => setAssistantMode((m) => (m === 'open' ? 'minimized' : 'open'))}
              className="h-9 px-3.5 rounded-full bg-[#14161B] border border-white/10 flex items-center gap-2 text-xs font-semibold text-zinc-200 hover:text-white hover:border-white/25 transition-colors"
            >
              <Bot className="w-4 h-4" />
              <span>Assistant</span>
            </button>

            <button
              type="button"
              onClick={() => handleNavigate('notifications')}
              aria-label="Notifications"
              className="w-10 h-10 rounded-full bg-[#14161B] border border-white/10 flex items-center justify-center text-zinc-300 hover:text-white relative"
            >
              <Bell className="w-4 h-4" />
              {unreadCount > 0 && (
                <span className="absolute -top-0.5 -right-0.5 min-w-[18px] h-[18px] px-1 rounded-full bg-white text-black text-[10px] font-bold flex items-center justify-center tabular-nums">
                  {unreadCount}
                </span>
              )}
            </button>

            <div className="flex items-center gap-2.5 pl-2 border-l border-white/10">
              <img
                src={user.avatar_url || '/src/assets/images/owner_avatar_1797427782928.jpg'}
                alt={user.name}
                referrerPolicy="no-referrer"
                className="w-9 h-9 rounded-full object-cover border border-white/15"
              />
              <div className="text-xs">
                <p className="font-semibold text-white">{user.name}</p>
                <p className="text-[11px] text-zinc-400">{user.email}</p>
              </div>
              <button
                type="button"
                onClick={handleLogout}
                title="Sign out"
                className="ml-2 p-2 rounded-xl hover:bg-white/10 text-zinc-400 hover:text-white"
              >
                <LogOut className="w-4 h-4" />
              </button>
            </div>
          </div>
        </header>

        {/* Scrollable Content Canvas: Light high-contrast workspace on desktop dashboard/subpages, seamless obsidian on mobile */}
        <main className="flex-1 p-4 pb-24 lg:p-7 lg:pb-10 lg:bg-[#F5F6F8] overflow-x-hidden">
          <div className="max-w-7xl mx-auto min-w-0">
            <ErrorBoundary>
              <Suspense
                fallback={
                  <div className="h-64 rounded-3xl bg-white/5 lg:bg-white border border-white/10 lg:border-zinc-200 animate-pulse" />
                }
              >
                {section === 'dashboard' && (
                  <DashboardView
                    data={dashboard}
                    loading={dashLoading}
                    range={range}
                    onRangeChange={(r, from, to) => {
                      setRange(r);
                      setCustomDates({ from, to });
                    }}
                    onNavigate={handleNavigate}
                  />
                )}

                {section === 'accounts' && (
                  <AccountCenterView
                    accounts={dashboard?.accounts || []}
                    selectedAccountId={selectedAccountId}
                    onSelectAccount={setSelectedAccountId}
                    onRefresh={loadDashboard}
                    onWorkspaceFocus={(focused) => {
                      if (focused) {
                        setAssistantMode((m) => (m === 'closed' ? 'minimized' : m));
                      }
                    }}
                  />
                )}

                {section === 'tasks' && (
                  <TaskCenterView
                    accounts={dashboard?.accounts || []}
                    initialSearch={globalSearch}
                    onOpenAccountWorkspace={(accId) => handleNavigate('accounts', accId)}
                    onRefreshDashboard={loadDashboard}
                  />
                )}

                {section === 'providers' && (
                  <TaskProvidersView
                    accounts={dashboard?.accounts || []}
                    onOpenAccountWorkspace={(accId) => handleNavigate('accounts', accId)}
                    onRefreshDashboard={loadDashboard}
                  />
                )}

                {section === 'ai-keys' && <AiKeysPoolView />}

                {section === 'training' && (
                  <TrainingCenterView key="live" initialTab="live" accounts={dashboard?.accounts || []} />
                )}
                {section === 'library' && (
                  <TrainingCenterView key="library" initialTab="library" accounts={dashboard?.accounts || []} />
                )}

                {section === 'permissions' && <PermissionCenterView accounts={dashboard?.accounts || []} />}

                {section === 'connector' && <ConnectorView />}

                {section === 'analytics' && <AnalyticsView />}

                {section === 'notifications' && <NotificationsView onUpdated={loadDashboard} />}

                {section === 'assistant' && <AssistantHubView onNavigate={handleNavigate} />}

                {section === 'settings' && <SettingsView />}

                {section === 'security' && <SecurityLogsView />}
              </Suspense>
            </ErrorBoundary>
          </div>
        </main>
      </div>

      {/* MOBILE BOTTOM NAVIGATION BAR (4 tabs, compact 56px matching Reference Image 1) */}
      <nav className="lg:hidden fixed bottom-0 left-0 right-0 z-40 h-14 bg-[#0A0A0C]/95 backdrop-blur-md border-t border-white/10 grid grid-cols-4 items-center">
        {(
          [
            ['dashboard', 'Home', Home],
            ['tasks', 'Tasks', ListTodo],
            ['analytics', 'Analytics', BarChart3],
            ['settings', 'Settings', Settings],
          ] as const
        ).map(([id, label, Icon]) => {
          const active = section === id;
          return (
            <button
              key={id}
              type="button"
              onClick={() => handleNavigate(id)}
              className={`flex flex-col items-center justify-center h-full gap-0.5 text-[10px] font-medium transition-colors ${
                active ? 'text-white' : 'text-zinc-500'
              }`}
            >
              <Icon className="w-4 h-4" />
              <span>{label}</span>
            </button>
          );
        })}
      </nav>

      {/* FLOATING AI ASSISTANT (Only visible when opened or minimized — never permanently blocking Dashboard) */}
      {section !== 'assistant' && (
        <FloatingAssistant
          onNavigate={handleNavigate}
          mode={assistantMode}
          onModeChange={setAssistantMode}
        />
      )}
    </div>
  );
}
