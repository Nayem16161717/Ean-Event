import React, { useState, useRef } from 'react';
import { Globe, ShieldCheck, HardDrive, Lock, Upload } from 'lucide-react';
import { api, setAuthToken, uploadBackupArchive } from '../lib/api';
import { t } from '../lib/i18n';
import type { AuthUser, Language } from '../shared/types';
import { Button, Field, Input } from './ui';
import { PWAInstallButton } from './PWAInstallButton';

interface AuthGateProps {
  needsSetup: boolean;
  passcodeRequired: boolean;
  companyName: string;
  deviceId: string;
  deviceName: string;
  lang: Language;
  onToggleLang: () => void;
  onAuthenticated: (user: AuthUser) => void;
  onBackupRestored?: () => void;
}

export function AuthGate({
  needsSetup,
  passcodeRequired,
  companyName,
  deviceId,
  deviceName,
  lang,
  onToggleLang,
  onAuthenticated,
  onBackupRestored,
}: AuthGateProps) {
  const [error, setError] = useState('');
  const [info, setInfo] = useState('');
  const [loading, setLoading] = useState(false);
  const restoreInputRef = useRef<HTMLInputElement | null>(null);

  // Login state
  const [identifier, setIdentifier] = useState('');
  const [password, setPassword] = useState('');

  // First-run Super Admin setup state
  const [fullName, setFullName] = useState('');
  const [username, setUsername] = useState('');
  const [email, setEmail] = useState('');
  const [setupPassword, setSetupPassword] = useState('');
  const [compEn, setCompEn] = useState(companyName || 'EAN Event');
  const [compAr, setCompAr] = useState('EAN Event');
  const [currency, setCurrency] = useState('SAR');
  const [passcode, setPasscode] = useState('');

  async function handleLogin(e: React.FormEvent) {
    e.preventDefault();
    setError('');
    setLoading(true);
    try {
      const res = await api<{ token: string; user: AuthUser }>('/auth/login', {
        method: 'POST',
        body: JSON.stringify({ identifier, password }),
      });
      setAuthToken(res.token);
      onAuthenticated(res.user);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Login failed.');
    } finally {
      setLoading(false);
    }
  }

  async function handleSetup(e: React.FormEvent) {
    e.preventDefault();
    setError('');
    setLoading(true);
    try {
      const res = await api<{ token: string; user: AuthUser }>('/auth/bootstrap', {
        method: 'POST',
        body: JSON.stringify({
          full_name: fullName,
          username,
          email,
          password: setupPassword,
          company_name: compEn,
          company_name_ar: compAr,
          currency,
          bootstrap_passcode: passcode || undefined,
        }),
      });
      setAuthToken(res.token);
      onAuthenticated(res.user);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Setup failed.');
    } finally {
      setLoading(false);
    }
  }

  return (
    <div className="min-h-screen bg-slate-50 flex flex-col lg:flex-row">
      {/* Left Architectural Brand Column */}
      <aside className="lg:w-[440px] bg-slate-900 text-white p-10 flex flex-col justify-between shrink-0">
        <div>
          <div className="flex items-center justify-between">
            <span className="font-display text-xl font-semibold tracking-tight">
              {t(lang, 'appName')}
            </span>
            <button
              onClick={onToggleLang}
              className="inline-flex items-center gap-1.5 text-xs text-slate-300 hover:text-white transition-colors cursor-pointer"
            >
              <Globe className="w-3.5 h-3.5" />
              <span>{lang === 'en' ? 'العربية' : 'English'}</span>
            </button>
          </div>

          <h1 className="font-display text-2xl font-semibold mt-12 leading-snug text-balance">
            {t(lang, 'appSubtitle')}
          </h1>
          <p className="text-sm text-slate-400 mt-4 leading-relaxed">
            {lang === 'en'
              ? 'Persistent local SQLite storage with central Supabase PostgreSQL sync, granular role-based access control, separated procurement, goods receiving (GRN), and accounts ledger.'
              : 'تخزين محلي دائم عبر SQLite مع مزامنة مركزية عبر Supabase PostgreSQL، وصلاحيات دقيقة للأدوار، وفصل كامل بين أوامر الشراء واستلام البضائع والحسابات.'}
          </p>

          <div className="mt-10 space-y-4 border-t border-slate-800 pt-8 text-xs text-slate-300">
            <div className="flex items-start gap-3">
              <ShieldCheck className="w-4 h-4 text-blue-400 shrink-0 mt-0.5" />
              <span>
                {lang === 'en'
                  ? 'Strict RBAC enforced on every server endpoint with Super Admin protection.'
                  : 'تطبيق صارم للصلاحيات على الخادم مع حماية حساب المدير الأعلى.'}
              </span>
            </div>
            <div className="flex items-start gap-3">
              <HardDrive className="w-4 h-4 text-blue-400 shrink-0 mt-0.5" />
              <span>
                {lang === 'en'
                  ? 'Inventory increases strictly from confirmed Goods Received Notes (GRN).'
                  : 'يزيد المخزون فقط عند تأكيد سندات استلام البضائع (GRN).'}
              </span>
            </div>
            <div className="flex items-start gap-3">
              <Lock className="w-4 h-4 text-blue-400 shrink-0 mt-0.5" />
              <span>
                {lang === 'en'
                  ? 'Idempotent transaction keys prevent duplicate receiving or payments.'
                  : 'مفاتيح منع التكرار تحمي من تكرار الاستلام أو المدفوعات.'}
              </span>
            </div>
          </div>
        </div>

        <div className="mt-10 pt-6 border-t border-slate-800 space-y-3">
          <PWAInstallButton lang={lang} variant="secondary" size="sm" />
          <div className="text-xs text-slate-400 flex flex-wrap items-center gap-x-2 gap-y-1 font-mono tabular-nums">
            <span>{deviceId}</span>
            <span aria-hidden="true">·</span>
            <span>{deviceName}</span>
          </div>
        </div>
      </aside>

      {/* Right Auth / First-Run Setup Form */}
      <main className="flex-1 flex items-center justify-center p-6 sm:p-12">
        <div className="w-full max-w-lg bg-white border border-slate-200 rounded-lg p-8">
          <h2 className="font-display text-xl font-semibold text-slate-900">
            {needsSetup ? t(lang, 'setupHeading') : t(lang, 'loginHeading')}
          </h2>
          <p className="text-sm text-slate-500 mt-1.5 leading-relaxed">
            {needsSetup ? t(lang, 'setupDesc') : t(lang, 'loginDesc')}
          </p>

          {error && (
            <div className="mt-5 p-3 rounded-md border border-red-200 bg-red-50 text-xs text-red-700">
              {error}
            </div>
          )}
          {info && (
            <div className="mt-5 p-3 rounded-md border border-emerald-200 bg-emerald-50 text-xs text-emerald-800">
              {info}
            </div>
          )}
          {info && (
            <div className="mt-5 p-3 rounded-md border border-emerald-200 bg-emerald-50 text-xs text-emerald-800">
              {info}
            </div>
          )}

          {needsSetup ? (
            <form onSubmit={handleSetup} className="mt-6 space-y-4">
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                <Field label={t(lang, 'companyNameEn')} required>
                  <Input value={compEn} onChange={(e) => setCompEn(e.target.value)} required />
                </Field>
                <Field label={t(lang, 'companyNameAr')}>
                  <Input value={compAr} onChange={(e) => setCompAr(e.target.value)} dir="rtl" />
                </Field>
              </div>
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                <Field label={t(lang, 'fullName')} required>
                  <Input
                    value={fullName}
                    onChange={(e) => setFullName(e.target.value)}
                    placeholder="e.g. Tariq Al-Harbi"
                    required
                  />
                </Field>
                <Field label={t(lang, 'currency')} required>
                  <Input value={currency} onChange={(e) => setCurrency(e.target.value.toUpperCase())} maxLength={8} required />
                </Field>
              </div>
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                <Field label={t(lang, 'username')} required>
                  <Input
                    value={username}
                    onChange={(e) => setUsername(e.target.value)}
                    placeholder="admin"
                    required
                  />
                </Field>
                <Field label={t(lang, 'email')} required>
                  <Input
                    type="email"
                    value={email}
                    onChange={(e) => setEmail(e.target.value)}
                    placeholder="admin@company.com"
                    required
                  />
                </Field>
              </div>
              <Field label={t(lang, 'password')} required hint="Minimum 8 characters. Stored using salted scrypt hashing.">
                <Input
                  type="password"
                  value={setupPassword}
                  onChange={(e) => setSetupPassword(e.target.value)}
                  minLength={8}
                  required
                />
              </Field>
              {passcodeRequired && (
                <Field label={t(lang, 'bootstrapPasscode')} required>
                  <Input
                    type="password"
                    value={passcode}
                    onChange={(e) => setPasscode(e.target.value)}
                    required
                  />
                </Field>
              )}
              <div className="pt-2 space-y-3">
                <Button type="submit" variant="primary" className="w-full" disabled={loading}>
                  {loading ? '...' : t(lang, 'createSuperAdmin')}
                </Button>
                <div className="border-t border-slate-200 pt-3 flex items-center justify-between gap-3">
                  <span className="text-xs text-slate-500">
                    {lang === 'ar'
                      ? 'هل لديك نسخة احتياطية سابقة؟'
                      : 'Already have a backup from before an update?'}
                  </span>
                  <input
                    ref={restoreInputRef}
                    type="file"
                    accept=".zip,.sqlite,.db"
                    className="hidden"
                    onChange={async (e) => {
                      const file = e.target.files?.[0];
                      e.target.value = '';
                      if (!file) return;
                      setError('');
                      setInfo('');
                      setLoading(true);
                      try {
                        const res = await uploadBackupArchive(file, passcode || undefined);
                        setInfo(res.message);
                        onBackupRestored?.();
                      } catch (err) {
                        setError(err instanceof Error ? err.message : 'Restore failed.');
                      } finally {
                        setLoading(false);
                      }
                    }}
                  />
                  <Button
                    type="button"
                    variant="secondary"
                    size="sm"
                    disabled={loading}
                    onClick={() => restoreInputRef.current?.click()}
                  >
                    <Upload className="w-3.5 h-3.5" />
                    <span>{lang === 'ar' ? 'استعادة نسخة' : 'Restore Backup'}</span>
                  </Button>
                </div>
              </div>
            </form>
          ) : (
            <form onSubmit={handleLogin} className="mt-6 space-y-4">
              <Field label={t(lang, 'usernameOrEmail')} required>
                <Input
                  value={identifier}
                  onChange={(e) => setIdentifier(e.target.value)}
                  autoComplete="username"
                  required
                />
              </Field>
              <Field label={t(lang, 'password')} required>
                <Input
                  type="password"
                  value={password}
                  onChange={(e) => setPassword(e.target.value)}
                  autoComplete="current-password"
                  required
                />
              </Field>
              <div className="pt-2">
                <Button type="submit" variant="primary" className="w-full" disabled={loading}>
                  {loading ? '...' : t(lang, 'signIn')}
                </Button>
              </div>
            </form>
          )}
        </div>
      </main>
    </div>
  );
}
