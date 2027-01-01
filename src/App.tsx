import React, { useEffect, useState, useCallback } from 'react';
import {
  LayoutDashboard,
  Package,
  Building2,
  ClipboardList,
  PackageCheck,
  CreditCard,
  Warehouse,
  ArrowLeftRight,
  BarChart3,
  Users,
  ShieldCheck,
  RefreshCw,
  HardDriveDownload,
  History,
  Settings,
  Bell,
  Globe,
  LogOut,
  Wifi,
  WifiOff,
  Menu,
  X,
  KeyRound,
} from 'lucide-react';
import { api, setAuthToken, setUnauthorizedHandler } from './lib/api';
import { t, type TKey } from './lib/i18n';
import { ROLE_LABELS } from './shared/permissions';
import type {
  AuthUser,
  CompanySettings,
  Language,
  NotificationItem,
  SyncStatus,
} from './shared/types';
import { AuthGate } from './components/AuthGate';
import { PWAInstallButton } from './components/PWAInstallButton';
import { Button, Field, Input, Modal, ToastStack, type ToastMessage } from './components/ui';
import { DashboardView } from './views/DashboardView';
import { ProductsView, SuppliersView } from './views/CatalogView';
import { GrnView, PurchaseOrdersView } from './views/ProcurementView';
import { InventoryView, PaymentsView, StockRequestsView } from './views/FinanceInventoryView';
import { OrganizationView, ReportsView } from './views/ReportsOrgView';
import {
  AuditLogsView,
  BackupView,
  SettingsDesktopView,
  SyncDevicesView,
  UsersRolesView,
} from './views/AdminSystemView';

type NavKey =
  | 'dashboard'
  | 'products'
  | 'suppliers'
  | 'pos'
  | 'grn'
  | 'payments'
  | 'inventory'
  | 'stock_requests'
  | 'reports'
  | 'org'
  | 'users'
  | 'sync'
  | 'backup'
  | 'audit'
  | 'settings';

interface NavItemDef {
  key: NavKey;
  labelKey: TKey;
  icon: React.ComponentType<{ className?: string }>;
  group: 'ops' | 'admin' | 'system';
  perm?: string;
}

const NAV_ITEMS: NavItemDef[] = [
  { key: 'dashboard', labelKey: 'navDashboard', icon: LayoutDashboard, group: 'ops' },
  { key: 'products', labelKey: 'navProducts', icon: Package, group: 'ops', perm: 'products.view' },
  { key: 'suppliers', labelKey: 'navSuppliers', icon: Building2, group: 'ops', perm: 'suppliers.view' },
  { key: 'pos', labelKey: 'navPOs', icon: ClipboardList, group: 'ops', perm: 'po.view' },
  { key: 'grn', labelKey: 'navGRN', icon: PackageCheck, group: 'ops', perm: 'grn.view' },
  { key: 'payments', labelKey: 'navPayments', icon: CreditCard, group: 'ops', perm: 'payments.view' },
  { key: 'inventory', labelKey: 'navInventory', icon: Warehouse, group: 'ops', perm: 'inventory.view' },
  { key: 'stock_requests', labelKey: 'navStockRequests', icon: ArrowLeftRight, group: 'ops', perm: 'inventory.view' },
  { key: 'reports', labelKey: 'navReports', icon: BarChart3, group: 'ops', perm: 'reports.view' },
  { key: 'org', labelKey: 'navOrg', icon: Users, group: 'admin', perm: 'org.view' },
  { key: 'users', labelKey: 'navUsers', icon: ShieldCheck, group: 'admin', perm: 'users.view' },
  { key: 'sync', labelKey: 'navSync', icon: RefreshCw, group: 'system' },
  { key: 'backup', labelKey: 'navBackup', icon: HardDriveDownload, group: 'system', perm: 'backup.manage' },
  { key: 'audit', labelKey: 'navAudit', icon: History, group: 'system', perm: 'audit.view' },
  { key: 'settings', labelKey: 'navSettings', icon: Settings, group: 'system' },
];

export default function App() {
  const [lang, setLang] = useState<Language>('en');
  const [bootLoading, setBootLoading] = useState(true);
  const [authStatus, setAuthStatus] = useState<{
    needsSetup: boolean;
    passcodeRequired: boolean;
    companyName: string;
    deviceId: string;
    deviceName: string;
  }>({
    needsSetup: false,
    passcodeRequired: false,
    companyName: 'EAN Event',
    deviceId: '',
    deviceName: '',
  });
  const [user, setUser] = useState<AuthUser | null>(null);
  const [settings, setSettings] = useState<CompanySettings | null>(null);
  const [syncStatus, setSyncStatus] = useState<SyncStatus | null>(null);
  const [activeView, setActiveView] = useState<NavKey>('dashboard');
  const [sidebarOpen, setSidebarOpen] = useState(false);

  const [notifications, setNotifications] = useState<NotificationItem[]>([]);
  const [unreadCount, setUnreadCount] = useState(0);
  const [notifOpen, setNotifOpen] = useState(false);

  const [pwOpen, setPwOpen] = useState(false);
  const [curPw, setCurPw] = useState('');
  const [newPw, setNewPw] = useState('');

  const [toasts, setToasts] = useState<ToastMessage[]>([]);
  const notify = useCallback((type: 'success' | 'error' | 'info', text: string) => {
    const id = Date.now() + Math.random();
    setToasts((prev) => [...prev, { id, type, text }]);
    setTimeout(() => {
      setToasts((prev) => prev.filter((x) => x.id !== id));
    }, 4500);
  }, []);

  // Apply RTL direction & language attribute cleanly
  useEffect(() => {
    document.documentElement.lang = lang;
    document.documentElement.dir = lang === 'ar' ? 'rtl' : 'ltr';
  }, [lang]);

  const checkAuthStatus = useCallback(async () => {
    try {
      const res = await api<{
        needsSetup: boolean;
        passcodeRequired: boolean;
        company: { company_name: string };
        deviceId: string;
        deviceName: string;
      }>('/auth/status');
      setAuthStatus({
        needsSetup: res.needsSetup,
        passcodeRequired: res.passcodeRequired,
        companyName: res.company?.company_name || 'EAN Event',
        deviceId: res.deviceId,
        deviceName: res.deviceName,
      });
    } finally {
      setBootLoading(false);
    }
  }, []);

  useEffect(() => {
    setUnauthorizedHandler(() => {
      setAuthToken(null);
      setUser(null);
    });
    checkAuthStatus();
  }, [checkAuthStatus]);

  const refreshMeta = useCallback(async () => {
    if (!user) return;
    try {
      const [stRes, syRes, nRes] = await Promise.all([
        api<{ settings: CompanySettings }>('/settings'),
        api<{ status: SyncStatus }>('/sync/status'),
        api<{ notifications: NotificationItem[]; unreadCount: number }>('/notifications'),
      ]);
      setSettings(stRes.settings);
      setSyncStatus(syRes.status);
      setNotifications(nRes.notifications);
      setUnreadCount(nRes.unreadCount);
    } catch {
      // ignore transient refresh failure
    }
  }, [user]);

  useEffect(() => {
    if (!user) return;
    refreshMeta();

    let es: EventSource | null = null;
    let cancelled = false;

    const connectSse = async () => {
      try {
        const res = await api<{ ticket: string }>('/p2p/events-ticket', { method: 'POST' });
        if (cancelled) return;
        es = new EventSource(`/api/p2p/events?ticket=${encodeURIComponent(res.ticket)}`);
        es.addEventListener('ledger:updated', (ev) => {
          refreshMeta();
          try {
            const detail = JSON.parse((ev as MessageEvent).data);
            window.dispatchEvent(new CustomEvent('mizan:ledger-updated', { detail }));
            if (detail?.remote) {
              notify('info', `Ledger synced automatically from peer (${detail.entity_type}).`);
            }
          } catch {
            window.dispatchEvent(new CustomEvent('mizan:ledger-updated'));
          }
        });
      } catch {
        // SSE optional if offline/restarting
      }
    };

    connectSse();
    return () => {
      cancelled = true;
      es?.close();
    };
  }, [user, refreshMeta, notify]);

  async function handleLogout() {
    try {
      await api('/auth/logout', { method: 'POST' });
    } catch {
      // ignore
    }
    setAuthToken(null);
    setUser(null);
    setActiveView('dashboard');
    checkAuthStatus();
  }

  async function handleQuickSync() {
    try {
      const res = await api<{ message: string; ok: boolean }>('/sync/run', { method: 'POST' });
      notify(res.ok ? 'success' : 'info', res.message);
      refreshMeta();
    } catch (err) {
      notify('error', err instanceof Error ? err.message : 'Sync denied.');
    }
  }

  async function handleMarkAllRead() {
    await api('/notifications/read-all', { method: 'POST' });
    refreshMeta();
  }

  async function handleChangePassword(e: React.FormEvent) {
    e.preventDefault();
    try {
      await api('/auth/change-password', {
        method: 'POST',
        body: JSON.stringify({ current_password: curPw, new_password: newPw }),
      });
      setCurPw('');
      setNewPw('');
      setPwOpen(false);
      notify('success', 'Password updated successfully.');
    } catch (err) {
      notify('error', err instanceof Error ? err.message : 'Password change failed.');
    }
  }

  if (bootLoading) {
    return (
      <div className="min-h-screen flex items-center justify-center bg-slate-50 text-sm text-slate-500">
        Initializing local SQLite database…
      </div>
    );
  }

  if (!user) {
    return (
      <AuthGate
        needsSetup={authStatus.needsSetup}
        passcodeRequired={authStatus.passcodeRequired}
        companyName={authStatus.companyName}
        deviceId={authStatus.deviceId}
        deviceName={authStatus.deviceName}
        lang={lang}
        onToggleLang={() => setLang((l) => (l === 'en' ? 'ar' : 'en'))}
        onAuthenticated={(u) => {
          setUser(u);
          setActiveView('dashboard');
        }}
        onBackupRestored={() => {
          checkAuthStatus();
        }}
      />
    );
  }

  const can = (perm?: string) => !perm || user.role === 'super_admin' || user.permissions.includes(perm);
  const visibleNav = NAV_ITEMS.filter((n) => can(n.perm));
  const currency = settings?.currency || 'SAR';
  const companyDisplay = lang === 'ar' && settings?.company_name_ar ? settings.company_name_ar : settings?.company_name || t(lang, 'appName');

  function renderMain() {
    const activeDef = NAV_ITEMS.find((x) => x.key === activeView);
    if (activeDef && !can(activeDef.perm)) {
      return (
        <div className="p-8 bg-white border border-slate-200 rounded-lg text-sm text-slate-600">
          {t(lang, 'accessRestricted')}
        </div>
      );
    }
    switch (activeView) {
      case 'dashboard':
        return <DashboardView user={user!} lang={lang} currency={currency} onNavigate={(v) => setActiveView(v as NavKey)} />;
      case 'products':
        return <ProductsView user={user!} lang={lang} currency={currency} notify={notify} />;
      case 'suppliers':
        return <SuppliersView user={user!} lang={lang} currency={currency} notify={notify} />;
      case 'pos':
        return <PurchaseOrdersView user={user!} lang={lang} currency={currency} notify={notify} />;
      case 'grn':
        return <GrnView user={user!} lang={lang} notify={notify} />;
      case 'payments':
        return <PaymentsView user={user!} lang={lang} currency={currency} notify={notify} />;
      case 'inventory':
        return <InventoryView user={user!} lang={lang} notify={notify} />;
      case 'stock_requests':
        return <StockRequestsView user={user!} lang={lang} notify={notify} />;
      case 'reports':
        return <ReportsView user={user!} lang={lang} companyName={companyDisplay} notify={notify} />;
      case 'org':
        return <OrganizationView user={user!} lang={lang} notify={notify} />;
      case 'users':
        return <UsersRolesView user={user!} lang={lang} notify={notify} />;
      case 'sync':
        return <SyncDevicesView user={user!} lang={lang} onSyncChanged={refreshMeta} notify={notify} />;
      case 'backup':
        return (
          <BackupView
            user={user!}
            lang={lang}
            notify={notify}
            onFullWipeComplete={() => {
              setAuthToken(null);
              setUser(null);
              setActiveView('dashboard');
              checkAuthStatus();
            }}
          />
        );
      case 'audit':
        return <AuditLogsView lang={lang} />;
      case 'settings':
        return (
          <SettingsDesktopView
            user={user!}
            lang={lang}
            settings={settings}
            onSettingsUpdated={refreshMeta}
            notify={notify}
          />
        );
    }
  }

  const groups: Array<{ id: 'ops' | 'admin' | 'system'; labelKey: TKey }> = [
    { id: 'ops', labelKey: 'navGroupOps' },
    { id: 'admin', labelKey: 'navGroupAdmin' },
    { id: 'system', labelKey: 'navGroupSystem' },
  ];

  const activeNavDef = NAV_ITEMS.find((n) => n.key === activeView);

  return (
    <div className="min-h-screen flex bg-slate-50 text-slate-900">
      {/* Mobile overlay */}
      {sidebarOpen && (
        <div
          className="fixed inset-0 z-30 bg-slate-900/40 lg:hidden"
          onClick={() => setSidebarOpen(false)}
        />
      )}

      {/* Left Sidebar Navigation */}
      <aside
        className={`fixed lg:sticky top-0 start-0 z-40 h-screen w-[260px] bg-white border-e border-slate-200 flex flex-col shrink-0 transition-transform duration-200 ${
          sidebarOpen ? 'translate-x-0' : lang === 'ar' ? 'translate-x-full lg:translate-x-0' : '-translate-x-full lg:translate-x-0'
        }`}
      >
        <div className="h-14 px-5 flex items-center justify-between border-b border-slate-200 shrink-0">
          <div className="min-w-0">
            <span className="font-display font-semibold text-base text-slate-900 tracking-tight truncate block">
              {t(lang, 'appName')}
            </span>
          </div>
          <button
            onClick={() => setSidebarOpen(false)}
            className="lg:hidden p-1 text-slate-500 hover:text-slate-900"
            aria-label="Close sidebar"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <nav className="flex-1 overflow-y-auto px-3 py-4 space-y-5">
          {groups.map((grp) => {
            const items = visibleNav.filter((n) => n.group === grp.id);
            if (items.length === 0) return null;
            return (
              <div key={grp.id}>
                <p className="px-2.5 mb-1.5 text-[11px] font-medium text-slate-400">
                  {t(lang, grp.labelKey)}
                </p>
                <div className="space-y-0.5">
                  {items.map((item) => {
                    const Icon = item.icon;
                    const active = activeView === item.key;
                    return (
                      <button
                        key={item.key}
                        onClick={() => {
                          setActiveView(item.key);
                          setSidebarOpen(false);
                        }}
                        className={`w-full flex items-center gap-2.5 px-2.5 py-2 rounded-md text-[13px] transition-colors whitespace-nowrap cursor-pointer ${
                          active
                            ? 'bg-blue-50 text-blue-800 font-medium'
                            : 'text-slate-700 hover:bg-slate-100 hover:text-slate-900'
                        }`}
                      >
                        <Icon className={`w-4 h-4 shrink-0 ${active ? 'text-blue-700' : 'text-slate-400'}`} />
                        <span className="truncate">{t(lang, item.labelKey)}</span>
                      </button>
                    );
                  })}
                </div>
              </div>
            );
          })}
        </nav>

        {/* User Profile Footer */}
        <div className="p-3 border-t border-slate-200 bg-slate-50/70 shrink-0">
          <div className="px-2 py-1.5">
            <div className="text-xs font-semibold text-slate-900 truncate">{user.full_name}</div>
            <div className="text-[11px] text-slate-500 truncate">
              {lang === 'ar' ? ROLE_LABELS[user.role].ar : ROLE_LABELS[user.role].en}
            </div>
          </div>
          <div className="mt-1 flex items-center gap-1">
            <button
              onClick={() => setPwOpen(true)}
              className="flex-1 inline-flex items-center justify-center gap-1.5 px-2 py-1.5 text-xs text-slate-600 hover:bg-white hover:text-slate-900 rounded border border-transparent hover:border-slate-200 transition-colors cursor-pointer"
            >
              <KeyRound className="w-3.5 h-3.5" />
              <span>{lang === 'en' ? 'Password' : 'كلمة المرور'}</span>
            </button>
            <button
              onClick={handleLogout}
              className="flex-1 inline-flex items-center justify-center gap-1.5 px-2 py-1.5 text-xs text-red-700 hover:bg-red-50 rounded transition-colors cursor-pointer"
            >
              <LogOut className="w-3.5 h-3.5" />
              <span>{t(lang, 'signOut')}</span>
            </button>
          </div>
        </div>
      </aside>

      {/* Main Content Area */}
      <div className="flex-1 flex flex-col min-w-0">
        {/* Top Workspace Header */}
        <header className="sticky top-0 z-20 h-14 bg-white border-b border-slate-200 px-4 sm:px-6 flex items-center justify-between gap-4 shrink-0">
          <div className="flex items-center gap-3 min-w-0">
            <button
              onClick={() => setSidebarOpen(true)}
              className="lg:hidden p-1.5 rounded hover:bg-slate-100 text-slate-600"
              aria-label="Open menu"
            >
              <Menu className="w-5 h-5" />
            </button>
            <div className="flex items-center gap-2 text-xs text-slate-500 min-w-0">
              <span className="truncate font-medium text-slate-700">{companyDisplay}</span>
              <span aria-hidden="true">/</span>
              <span className="truncate text-slate-900 font-medium">
                {activeNavDef ? t(lang, activeNavDef.labelKey) : ''}
              </span>
            </div>
          </div>

          <div className="flex items-center gap-3 shrink-0">
            {/* Real Sync State */}
            {syncStatus && (
              <div className="hidden md:flex items-center gap-2 text-xs text-slate-600">
                {syncStatus.online ? (
                  <Wifi className="w-3.5 h-3.5 text-emerald-600" />
                ) : (
                  <WifiOff className="w-3.5 h-3.5 text-amber-600" />
                )}
                <span className="whitespace-nowrap">
                  {syncStatus.online ? t(lang, 'online') : t(lang, 'offline')}
                  {syncStatus.pending_uploads > 0 && ` · ${syncStatus.pending_uploads} queued`}
                </span>
                {can('sync.manage') && (
                  <Button variant="ghost" size="sm" onClick={handleQuickSync}>
                    <RefreshCw className="w-3.5 h-3.5" />
                  </Button>
                )}
              </div>
            )}

            <PWAInstallButton lang={lang} variant="secondary" size="sm" />

            {/* Language Switch */}
            <button
              onClick={() => setLang((l) => (l === 'en' ? 'ar' : 'en'))}
              className="inline-flex items-center gap-1.5 px-2.5 py-1.5 text-xs font-medium text-slate-700 border border-slate-200 rounded-md hover:bg-slate-50 whitespace-nowrap shrink-0 cursor-pointer"
            >
              <Globe className="w-3.5 h-3.5 text-slate-500" />
              <span>{lang === 'en' ? 'العربية' : 'EN'}</span>
            </button>

            {/* Notifications */}
            <button
              onClick={() => setNotifOpen(true)}
              className="relative p-2 text-slate-600 hover:bg-slate-100 rounded-md transition-colors cursor-pointer"
              aria-label={t(lang, 'notifications')}
            >
              <Bell className="w-4 h-4" />
              {unreadCount > 0 && (
                <span className="absolute -top-0.5 -end-0.5 min-w-[16px] h-4 px-1 rounded-full bg-blue-700 text-white text-[10px] font-mono flex items-center justify-center">
                  {unreadCount}
                </span>
              )}
            </button>
          </div>
        </header>

        <main className="flex-1 p-5 sm:p-7 max-w-[1440px] w-full mx-auto">
          {renderMain()}
        </main>
      </div>

      {/* Notifications Drawer */}
      <Modal open={notifOpen} onClose={() => setNotifOpen(false)} title={t(lang, 'notifications')} width="max-w-md">
        <div className="space-y-3">
          {unreadCount > 0 && (
            <div className="flex justify-end">
              <Button variant="ghost" size="sm" onClick={handleMarkAllRead}>
                {t(lang, 'markAllRead')}
              </Button>
            </div>
          )}
          {notifications.length === 0 ? (
            <p className="text-xs text-slate-500 py-8 text-center">{t(lang, 'noNotifications')}</p>
          ) : (
            <div className="divide-y divide-slate-100">
              {notifications.map((n) => (
                <div key={n.id} className={`py-3 ${n.is_read ? 'opacity-65' : ''}`}>
                  <div className="text-xs font-semibold text-slate-900">
                    {lang === 'ar' && n.title_ar ? n.title_ar : n.title}
                  </div>
                  <div className="text-xs text-slate-600 mt-0.5 leading-relaxed">{n.message}</div>
                  <div className="text-[11px] font-mono text-slate-400 mt-1">{n.module} · {new Date(n.created_at).toLocaleString('en-GB')}</div>
                </div>
              ))}
            </div>
          )}
        </div>
      </Modal>

      {/* Change Password Modal */}
      <Modal open={pwOpen} onClose={() => setPwOpen(false)} title={t(lang, 'changePassword')} width="max-w-sm">
        <form onSubmit={handleChangePassword} className="space-y-4">
          <Field label={t(lang, 'currentPassword')} required>
            <Input type="password" value={curPw} onChange={(e) => setCurPw(e.target.value)} required />
          </Field>
          <Field label={t(lang, 'newPassword')} required hint="Minimum 8 characters">
            <Input type="password" minLength={8} value={newPw} onChange={(e) => setNewPw(e.target.value)} required />
          </Field>
          <div className="flex justify-end gap-2">
            <Button variant="secondary" onClick={() => setPwOpen(false)}>{t(lang, 'cancel')}</Button>
            <Button type="submit" variant="primary">{t(lang, 'save')}</Button>
          </div>
        </form>
      </Modal>

      <ToastStack
        toasts={toasts}
        onDismiss={(id) => setToasts((prev) => prev.filter((x) => x.id !== id))}
      />
    </div>
  );
}
