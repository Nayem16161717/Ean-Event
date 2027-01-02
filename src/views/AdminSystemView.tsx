import React, { useEffect, useState, useCallback } from 'react';
import {
  Plus,
  RefreshCw,
  Download,
  RotateCcw,
  Shield,
  Wifi,
  WifiOff,
  FileCode2,
  AlertTriangle,
  BookOpen,
  Globe,
  Copy,
  Trash2,
  Upload,
  Cloud,
  ShieldCheck,
  History,
  CheckCircle2,
} from 'lucide-react';
import { api, downloadProtectedFile, uploadBackupArchive } from '../lib/api';
import { formatBytes, formatDateTime, t } from '../lib/i18n';
import { PERMISSIONS, ROLE_LABELS, type RoleKey } from '../shared/permissions';
import type {
  AuditLog,
  AuthUser,
  BackupRecord,
  CompanySettings,
  Department,
  DeviceRecord,
  Language,
  SyncQueueItem,
  SyncStatus,
  UserRecord,
} from '../shared/types';
import {
  Button,
  ConfirmDialog,
  EmptyState,
  Field,
  Input,
  Modal,
  SectionHeader,
  Select,
  StatusText,
  Surface,
  TableShell,
  Td,
  Th,
} from '../components/ui';
import { P2PMeshPanel } from '../components/P2PMeshPanel';

export function UsersRolesView({
  user,
  lang,
  notify,
}: {
  user: AuthUser;
  lang: Language;
  notify: (type: 'success' | 'error' | 'info', text: string) => void;
}) {
  const can = (p: string) => user.role === 'super_admin' || user.permissions.includes(p);
  const [users, setUsers] = useState<UserRecord[]>([]);
  const [departments, setDepartments] = useState<Department[]>([]);
  const [tab, setTab] = useState<'users' | 'roles'>('users');
  const [rolesData, setRolesData] = useState<Array<{ role_key: RoleKey; label_en: string; label_ar: string; permissions: string[] }>>([]);
  const [selectedRole, setSelectedRole] = useState<RoleKey>('manager');

  const [createOpen, setCreateOpen] = useState(false);
  const [permUser, setPermUser] = useState<UserRecord | null>(null);
  const [overridesMap, setOverridesMap] = useState<Record<string, 'default' | 'grant' | 'revoke'>>({});

  // Create user form
  const [fullName, setFullName] = useState('');
  const [username, setUsername] = useState('');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [role, setRole] = useState<RoleKey>('viewer');
  const [deptId, setDeptId] = useState('');

  const load = useCallback(async () => {
    try {
      const [uRes, rRes, dRes] = await Promise.all([
        api<{ users: UserRecord[] }>('/users'),
        api<{ roles: Array<{ role_key: RoleKey; label_en: string; label_ar: string; permissions: string[] }> }>('/roles'),
        can('org.view') ? api<{ departments: Department[] }>('/org/departments') : Promise.resolve({ departments: [] }),
      ]);
      setUsers(uRes.users);
      setRolesData(rRes.roles);
      setDepartments(dRes.departments);
    } catch (err) {
      notify('error', err instanceof Error ? err.message : 'Failed to load users.');
    }
  }, []);

  useEffect(() => {
    load();
  }, [load]);

  async function handleCreateUser(e: React.FormEvent) {
    e.preventDefault();
    try {
      await api('/users', {
        method: 'POST',
        body: JSON.stringify({ full_name: fullName, username, email, password, role, department_id: deptId || null }),
      });
      notify('success', 'User account created.');
      setCreateOpen(false);
      setFullName(''); setUsername(''); setEmail(''); setPassword('');
      load();
    } catch (err) {
      notify('error', err instanceof Error ? err.message : 'Failed to create user.');
    }
  }

  async function toggleStatus(u: UserRecord) {
    const next = u.status === 'active' ? 'suspended' : 'active';
    try {
      await api(`/users/${u.id}`, { method: 'PUT', body: JSON.stringify({ status: next }) });
      notify('success', `User ${next}.`);
      load();
    } catch (err) {
      notify('error', err instanceof Error ? err.message : 'Action denied.');
    }
  }

  async function removeUser(u: UserRecord) {
    try {
      await api(`/users/${u.id}`, { method: 'DELETE' });
      notify('success', 'User removed (or suspended if linked to audit history).');
      load();
    } catch (err) {
      notify('error', err instanceof Error ? err.message : 'Action denied.');
    }
  }

  function openPermOverrides(u: UserRecord) {
    setPermUser(u);
    const map: Record<string, 'default' | 'grant' | 'revoke'> = {};
    for (const p of PERMISSIONS) map[p.key] = 'default';
    for (const ov of u.overrides || []) map[ov.permission_key] = ov.effect;
    setOverridesMap(map);
  }

  async function saveUserOverrides() {
    if (!permUser) return;
    const overrides = Object.entries(overridesMap)
      .filter(([, effect]) => effect !== 'default')
      .map(([permission_key, effect]) => ({ permission_key, effect }));
    try {
      await api(`/users/${permUser.id}/permissions`, { method: 'PUT', body: JSON.stringify({ overrides }) });
      notify('success', `Custom permissions saved for ${permUser.full_name}.`);
      setPermUser(null);
      load();
    } catch (err) {
      notify('error', err instanceof Error ? err.message : 'Failed to save overrides.');
    }
  }

  async function toggleRolePerm(roleKey: RoleKey, permKey: string) {
    const r = rolesData.find((x) => x.role_key === roleKey);
    if (!r) return;
    const has = r.permissions.includes(permKey);
    const next = has ? r.permissions.filter((p) => p !== permKey) : [...r.permissions, permKey];
    try {
      await api(`/roles/${roleKey}/permissions`, { method: 'PUT', body: JSON.stringify({ permissions: next }) });
      setRolesData((prev) => prev.map((x) => (x.role_key === roleKey ? { ...x, permissions: next } : x)));
      notify('success', 'Role permissions updated.');
    } catch (err) {
      notify('error', err instanceof Error ? err.message : 'Cannot update role.');
    }
  }

  const assignableRoles = (Object.keys(ROLE_LABELS) as RoleKey[]).filter((rk) =>
    user.role === 'super_admin' ? true : rk !== 'super_admin' && rk !== 'manager'
  );
  const currentRoleDef = rolesData.find((r) => r.role_key === selectedRole);

  return (
    <div className="space-y-5">
      <SectionHeader
        title={t(lang, 'navUsers')}
        subtitle={
          lang === 'en'
            ? 'Enforced on both UI and server API. Super Admin cannot be downgraded or removed by any Manager.'
            : 'تُفرض الصلاحيات على الواجهة والخادم معاً. لا يمكن لأي مدير تعديل أو حذف المدير الأعلى.'
        }
        action={
          <div className="flex items-center gap-2">
            <div className="inline-flex items-center gap-1 p-1 bg-slate-100 rounded-md">
              <button onClick={() => setTab('users')} className={`px-3 py-1 text-xs font-medium rounded cursor-pointer ${tab === 'users' ? 'bg-white text-slate-900 shadow-xs' : 'text-slate-600'}`}>Users</button>
              <button onClick={() => setTab('roles')} className={`px-3 py-1 text-xs font-medium rounded cursor-pointer ${tab === 'roles' ? 'bg-white text-slate-900 shadow-xs' : 'text-slate-600'}`}>Role Matrix</button>
            </div>
            {can('users.create') && (
              <Button variant="primary" size="sm" onClick={() => setCreateOpen(true)}>
                <Plus className="w-4 h-4" /> Create User
              </Button>
            )}
          </div>
        }
      />

      {tab === 'users' ? (
        <Surface className="overflow-hidden">
          <TableShell>
            <thead>
              <tr>
                <Th>User</Th>
                <Th>Username / Email</Th>
                <Th>Role</Th>
                <Th>Department</Th>
                <Th>Last Login</Th>
                <Th>Status</Th>
                <Th align="end">Actions</Th>
              </tr>
            </thead>
            <tbody>
              {users.map((u) => {
                const isSA = u.role === 'super_admin';
                const canModify = user.role === 'super_admin' || (!isSA && u.role !== 'manager');
                return (
                  <tr key={u.id} className="hover:bg-slate-50">
                    <Td className="font-medium text-slate-900">{u.full_name}</Td>
                    <Td className="text-xs">
                      <div className="font-mono">{u.username}</div>
                      <div className="text-slate-500">{u.email}</div>
                    </Td>
                    <Td className="text-xs font-medium">
                      {lang === 'ar' ? ROLE_LABELS[u.role].ar : ROLE_LABELS[u.role].en}
                      {(u.overrides?.length || 0) > 0 && (
                        <span className="text-blue-700 ms-1.5">· {u.overrides!.length} custom</span>
                      )}
                    </Td>
                    <Td className="text-xs text-slate-600">{u.department_name || '—'}</Td>
                    <Td className="text-xs font-mono text-slate-500">{formatDateTime(u.last_login_at)}</Td>
                    <Td><StatusText status={u.status} /></Td>
                    <Td align="end">
                      <div className="flex items-center justify-end gap-1">
                        {can('roles.manage') && !isSA && (
                          <Button variant="ghost" size="sm" onClick={() => openPermOverrides(u)}>
                            <Shield className="w-3.5 h-3.5" /> Permissions
                          </Button>
                        )}
                        {can('users.edit') && canModify && u.id !== user.id && (
                          <Button variant="ghost" size="sm" onClick={() => toggleStatus(u)}>
                            {u.status === 'active' ? 'Suspend' : 'Activate'}
                          </Button>
                        )}
                        {can('users.remove') && canModify && u.id !== user.id && (
                          <Button variant="ghost" size="sm" className="text-red-600" onClick={() => removeUser(u)}>
                            Remove
                          </Button>
                        )}
                      </div>
                    </Td>
                  </tr>
                );
              })}
            </tbody>
          </TableShell>
        </Surface>
      ) : (
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-5">
          <Surface className="lg:col-span-3 p-2 h-fit">
            {rolesData.map((r) => (
              <button
                key={r.role_key}
                onClick={() => setSelectedRole(r.role_key)}
                className={`w-full text-start px-3 py-2 rounded-md text-xs font-medium cursor-pointer ${
                  selectedRole === r.role_key ? 'bg-blue-50 text-blue-800' : 'text-slate-700 hover:bg-slate-50'
                }`}
              >
                {lang === 'ar' ? r.label_ar : r.label_en}
              </button>
            ))}
          </Surface>
          <Surface className="lg:col-span-9 p-5">
            <div className="flex items-center justify-between pb-3 mb-4 border-b border-slate-200">
              <div>
                <h3 className="text-sm font-semibold text-slate-900">
                  {currentRoleDef ? (lang === 'ar' ? currentRoleDef.label_ar : currentRoleDef.label_en) : ''}
                </h3>
                <p className="text-xs text-slate-500">
                  {selectedRole === 'super_admin'
                    ? 'Super Admin always holds unrestricted authority.'
                    : can('roles.manage')
                    ? 'Toggle permissions below to customize exact role capabilities.'
                    : 'View only. Only Super Admin can modify role permissions.'}
                </p>
              </div>
            </div>
            <div className="grid grid-cols-1 md:grid-cols-2 gap-2.5">
              {PERMISSIONS.map((p) => {
                const checked = selectedRole === 'super_admin' || Boolean(currentRoleDef?.permissions.includes(p.key));
                const disabled = !can('roles.manage') || selectedRole === 'super_admin';
                return (
                  <label
                    key={p.key}
                    className={`flex items-start gap-2.5 p-2.5 rounded border text-xs ${
                      checked ? 'border-blue-200 bg-blue-50/40' : 'border-slate-200'
                    } ${disabled ? 'opacity-75' : 'cursor-pointer'}`}
                  >
                    <input
                      type="checkbox"
                      checked={checked}
                      disabled={disabled}
                      onChange={() => toggleRolePerm(selectedRole, p.key)}
                      className="mt-0.5"
                    />
                    <span>
                      <span className="font-medium text-slate-900 block">{lang === 'ar' ? p.labelAr : p.labelEn}</span>
                      <span className="text-slate-500 font-mono text-[11px]">{p.module} · {p.key}</span>
                    </span>
                  </label>
                );
              })}
            </div>
          </Surface>
        </div>
      )}

      {/* Create User Modal */}
      <Modal open={createOpen} onClose={() => setCreateOpen(false)} title="Create New User" width="max-w-md">
        <form onSubmit={handleCreateUser} className="space-y-4">
          <Field label="Full Name" required><Input value={fullName} onChange={(e) => setFullName(e.target.value)} required /></Field>
          <div className="grid grid-cols-2 gap-3">
            <Field label="Username" required><Input value={username} onChange={(e) => setUsername(e.target.value)} required /></Field>
            <Field label="Role" required>
              <Select value={role} onChange={(e) => setRole(e.target.value as RoleKey)}>
                {assignableRoles.map((rk) => (
                  <option key={rk} value={rk}>{ROLE_LABELS[rk].en}</option>
                ))}
              </Select>
            </Field>
          </div>
          <Field label="Email" required><Input type="email" value={email} onChange={(e) => setEmail(e.target.value)} required /></Field>
          <Field label="Password (min 8 chars)" required><Input type="password" minLength={8} value={password} onChange={(e) => setPassword(e.target.value)} required /></Field>
          <Field label="Department">
            <Select value={deptId} onChange={(e) => setDeptId(e.target.value)}>
              <option value="">None</option>
              {departments.map((d) => <option key={d.id} value={d.id}>{d.name}</option>)}
            </Select>
          </Field>
          <div className="flex justify-end gap-2">
            <Button variant="secondary" onClick={() => setCreateOpen(false)}>{t(lang, 'cancel')}</Button>
            <Button type="submit" variant="primary">Create User</Button>
          </div>
        </form>
      </Modal>

      {/* Per-User Custom Permission Overrides Modal */}
      <Modal
        open={Boolean(permUser)}
        onClose={() => setPermUser(null)}
        title={`Custom Permissions — ${permUser?.full_name || ''}`}
        subtitle="Explicitly grant or revoke individual permissions on top of this user's assigned role."
        width="max-w-3xl"
      >
        <div className="grid grid-cols-1 md:grid-cols-2 gap-2.5 max-h-[55vh] overflow-y-auto pe-1">
          {PERMISSIONS.map((p) => (
            <div key={p.key} className="flex items-center justify-between gap-2 p-2.5 border border-slate-200 rounded text-xs">
              <div>
                <div className="font-medium text-slate-900">{lang === 'ar' ? p.labelAr : p.labelEn}</div>
                <div className="text-slate-500 font-mono text-[11px]">{p.key}</div>
              </div>
              <Select
                className="w-28 py-1 text-xs"
                value={overridesMap[p.key] || 'default'}
                onChange={(e) => setOverridesMap((prev) => ({ ...prev, [p.key]: e.target.value as 'default' | 'grant' | 'revoke' }))}
              >
                <option value="default">Role Default</option>
                <option value="grant">Grant</option>
                <option value="revoke">Revoke</option>
              </Select>
            </div>
          ))}
        </div>
        <div className="flex justify-end gap-2 mt-5 pt-3 border-t border-slate-200">
          <Button variant="secondary" onClick={() => setPermUser(null)}>{t(lang, 'cancel')}</Button>
          <Button variant="primary" onClick={saveUserOverrides}>Save Overrides</Button>
        </div>
      </Modal>
    </div>
  );
}

export function SyncDevicesView({
  user,
  lang,
  onSyncChanged,
  notify,
}: {
  user: AuthUser;
  lang: Language;
  onSyncChanged: () => void;
  notify: (type: 'success' | 'error' | 'info', text: string) => void;
}) {
  const canSync = user.role === 'super_admin' || user.permissions.includes('sync.manage');
  const canDevices = user.role === 'super_admin' || user.permissions.includes('devices.manage');
  const [status, setStatus] = useState<SyncStatus | null>(null);
  const [queue, setQueue] = useState<SyncQueueItem[]>([]);
  const [devices, setDevices] = useState<DeviceRecord[]>([]);
  const [syncing, setSyncing] = useState(false);

  const load = useCallback(async () => {
    const sRes = await api<{ status: SyncStatus }>('/sync/status');
    setStatus(sRes.status);
    if (canSync) {
      const qRes = await api<{ items: SyncQueueItem[] }>('/sync/queue');
      setQueue(qRes.items);
    }
    if (canDevices) {
      const dRes = await api<{ devices: DeviceRecord[] }>('/devices');
      setDevices(dRes.devices);
    }
  }, [canSync, canDevices]);

  useEffect(() => {
    load().catch(() => {});
  }, [load]);

  async function toggleMode() {
    if (!status) return;
    try {
      await api('/sync/mode', { method: 'POST', body: JSON.stringify({ online: !status.online }) });
      notify('info', !status.online ? 'Switched to Online Mode.' : 'Switched to Offline Mode. Writes remain queued in SQLite.');
      load();
      onSyncChanged();
    } catch (err) {
      notify('error', err instanceof Error ? err.message : 'Mode switch failed.');
    }
  }

  async function runSync() {
    setSyncing(true);
    try {
      const res = await api<{ message: string; ok: boolean }>('/sync/run', { method: 'POST' });
      notify(res.ok ? 'success' : 'info', res.message);
      load();
      onSyncChanged();
    } catch (err) {
      notify('error', err instanceof Error ? err.message : 'Sync failed.');
    } finally {
      setSyncing(false);
    }
  }

  async function revokeDevice(id: string) {
    try {
      const res = await api<{ pending_unsynced_count: number }>(`/devices/${id}/revoke`, { method: 'POST' });
      notify(
        res.pending_unsynced_count > 0 ? 'info' : 'success',
        res.pending_unsynced_count > 0
          ? `Device revoked. Warning: ${res.pending_unsynced_count} unsynced record(s) remained on that device.`
          : 'Device revoked and active sessions terminated.'
      );
      load();
    } catch (err) {
      notify('error', err instanceof Error ? err.message : 'Revoke failed.');
    }
  }

  async function reactivateDevice(id: string) {
    await api(`/devices/${id}/reactivate`, { method: 'POST' });
    notify('success', 'Device reactivated.');
    load();
  }

  async function downloadSnapshot() {
    await downloadProtectedFile('/sync/full-snapshot', `mizan_erp_full_snapshot_${new Date().toISOString().slice(0, 10)}.json`);
  }

  return (
    <div className="space-y-6">
      <SectionHeader
        title={t(lang, 'navSync')}
        subtitle={lang === 'en' ? 'Local SQLite outbox, incremental Supabase sync cursor, conflict resolution, and authorized device registry.' : 'قائمة انتظار المزامنة المحلية والأجهزة المصرح بها.'}
        action={
          <div className="flex items-center gap-2">
            <Button variant="secondary" size="sm" onClick={downloadSnapshot}>
              <Download className="w-4 h-4" /> Full Snapshot
            </Button>
            {canSync && (
              <>
                <Button variant="secondary" size="sm" onClick={toggleMode}>
                  {status?.online ? <WifiOff className="w-4 h-4" /> : <Wifi className="w-4 h-4" />}
                  <span>{status?.online ? 'Simulate Offline' : 'Go Online'}</span>
                </Button>
                <Button variant="primary" size="sm" onClick={runSync} disabled={syncing}>
                  <RefreshCw className={`w-4 h-4 ${syncing ? 'animate-spin' : ''}`} />
                  <span>{t(lang, 'syncNow')}</span>
                </Button>
              </>
            )}
          </div>
        }
      />

      {status && (
        <div className="grid grid-cols-2 lg:grid-cols-4 gap-4">
          <Surface className="p-4">
            <p className="text-xs text-slate-500">Connection State</p>
            <p className={`text-lg font-semibold mt-1 ${status.online ? 'text-emerald-700' : 'text-amber-700'}`}>
              {status.online ? 'Online' : 'Offline Mode'}
            </p>
            <p className="text-xs text-slate-500 mt-1">{status.cloud_configured ? 'Supabase connected' : 'Local SQLite mode'}</p>
          </Surface>
          <Surface className="p-4">
            <p className="text-xs text-slate-500">Pending Uploads</p>
            <p className="font-mono tabular-nums text-lg font-semibold text-slate-900 mt-1">{status.pending_uploads}</p>
            <p className="text-xs text-slate-500 mt-1">Conflicts: {status.conflicts_count} · Failed: {status.failed_count}</p>
          </Surface>
          <Surface className="p-4">
            <p className="text-xs text-slate-500">Incremental Cursor</p>
            <p className="font-mono tabular-nums text-lg font-semibold text-slate-900 mt-1">#{status.sync_cursor}</p>
            <p className="text-xs text-slate-500 mt-1">Last sync: {formatDateTime(status.last_sync_at)}</p>
          </Surface>
          <Surface className="p-4">
            <p className="text-xs text-slate-500">Local SQLite File</p>
            <p className="font-mono tabular-nums text-lg font-semibold text-slate-900 mt-1">{formatBytes(status.local_db_size_bytes)}</p>
            <p className="text-xs font-mono text-slate-500 mt-1 truncate">{status.device_id}</p>
          </Surface>
        </div>
      )}

      <P2PMeshPanel
        user={user}
        lang={lang}
        onLedgerChanged={() => {
          load();
          onSyncChanged();
        }}
        notify={notify}
      />

      {canSync && (
        <Surface className="overflow-hidden">
          <div className="px-5 py-3.5 border-b border-slate-200"><h3 className="text-sm font-semibold text-slate-900">Synchronization Queue</h3></div>
          {queue.length === 0 ? (
            <EmptyState title="Queue is empty" description="Every create, update, approval, and GRN event is queued with a unique transaction ID and device ID." />
          ) : (
            <TableShell>
              <thead>
                <tr>
                  <Th>TX ID</Th>
                  <Th>Entity</Th>
                  <Th>Operation</Th>
                  <Th>Device</Th>
                  <Th>Status</Th>
                  <Th>Created</Th>
                  <Th align="end">Resolve</Th>
                </tr>
              </thead>
              <tbody>
                {queue.map((item) => (
                  <tr key={item.id} className="hover:bg-slate-50">
                    <Td className="font-mono text-xs">{item.tx_id.slice(0, 12)}…</Td>
                    <Td className="text-xs">{item.entity_type}</Td>
                    <Td className="text-xs capitalize">{item.operation}</Td>
                    <Td className="font-mono text-xs text-slate-500">{item.device_id}</Td>
                    <Td><StatusText status={item.status} /></Td>
                    <Td className="text-xs font-mono text-slate-500">{formatDateTime(item.created_at)}</Td>
                    <Td align="end">
                      {(item.status === 'conflict' || item.status === 'failed') && (
                        <div className="flex justify-end gap-1">
                          <Button variant="secondary" size="sm" onClick={async () => {
                            await api(`/sync/queue/${item.id}/resolve`, { method: 'POST', body: JSON.stringify({ resolution: 'retry' }) });
                            load();
                          }}>Retry</Button>
                          <Button variant="ghost" size="sm" onClick={async () => {
                            await api(`/sync/queue/${item.id}/resolve`, { method: 'POST', body: JSON.stringify({ resolution: 'keep_local' }) });
                            load();
                          }}>Keep Local</Button>
                        </div>
                      )}
                    </Td>
                  </tr>
                ))}
              </tbody>
            </TableShell>
          )}
        </Surface>
      )}

      {canDevices && (
        <Surface className="overflow-hidden">
          <div className="px-5 py-3.5 border-b border-slate-200">
            <h3 className="text-sm font-semibold text-slate-900">Registered Computers / Devices</h3>
          </div>
          <TableShell>
            <thead>
              <tr>
                <Th>Device ID</Th>
                <Th>Name</Th>
                <Th>OS</Th>
                <Th>Last Sync</Th>
                <Th align="end">Pending</Th>
                <Th>Status</Th>
                <Th align="end">Actions</Th>
              </tr>
            </thead>
            <tbody>
              {devices.map((d) => (
                <tr key={d.id} className="hover:bg-slate-50">
                  <Td className="font-mono text-xs font-medium">{d.device_id}</Td>
                  <Td className="text-xs">{d.device_name}</Td>
                  <Td className="text-xs text-slate-500">{d.os_info}</Td>
                  <Td className="text-xs font-mono text-slate-500">{formatDateTime(d.last_sync_at)}</Td>
                  <Td align="end" className="font-mono tabular-nums text-xs">{d.pending_uploads ?? 0}</Td>
                  <Td><StatusText status={d.status} /></Td>
                  <Td align="end">
                    {d.status === 'active' ? (
                      <Button variant="ghost" size="sm" className="text-red-600" onClick={() => revokeDevice(d.id)}>Revoke</Button>
                    ) : (
                      <Button variant="secondary" size="sm" onClick={() => reactivateDevice(d.id)}>Reactivate</Button>
                    )}
                  </Td>
                </tr>
              ))}
            </tbody>
          </TableShell>
        </Surface>
      )}
    </div>
  );
}

export function BackupView({
  user,
  lang,
  notify,
  onFullWipeComplete,
}: {
  user: AuthUser;
  lang: Language;
  notify: (type: 'success' | 'error' | 'info', text: string) => void;
  onFullWipeComplete?: () => void;
}) {
  const isSuperAdmin = user.role === 'super_admin';
  const [backups, setBackups] = useState<BackupRecord[]>([]);
  const [pendingCount, setPendingCount] = useState(0);
  const [notes, setNotes] = useState('');
  const [restoreTarget, setRestoreTarget] = useState<BackupRecord | null>(null);
  const [downloadingArchive, setDownloadingArchive] = useState(false);
  const [exportToken, setExportToken] = useState<string | null>(null);
  const [exportedAt, setExportedAt] = useState<string | null>(null);

  const [resetOpen, setResetOpen] = useState(false);
  const [resetPassword, setResetPassword] = useState('');
  const [resetConfirmText, setResetConfirmText] = useState('');
  const [removeOtherUsers, setRemoveOtherUsers] = useState(false);
  const [wipeSuperAdmin, setWipeSuperAdmin] = useState(false);
  const [resetSettings, setResetSettings] = useState(false);
  const [resetting, setResetting] = useState(false);
  const [uploadingRestore, setUploadingRestore] = useState(false);
  const [cloudSnap, setCloudSnap] = useState<{
    configured: boolean;
    last_push_at: string | null;
    last_restore_at: string | null;
    last_checksum?: string | null;
    synced_uploads_count?: number;
    last_error: string | null;
    pushing: boolean;
  } | null>(null);
  const [pushingCloud, setPushingCloud] = useState(false);
  const [cloudHistory, setCloudHistory] = useState<Array<{ filename: string; updated_at: string | null; size_bytes: number }>>([]);
  const [historyRestoreTarget, setHistoryRestoreTarget] = useState<{ filename: string; updated_at: string | null; size_bytes: number } | null>(null);
  const [restoringHistory, setRestoringHistory] = useState(false);
  const [dbHealth, setDbHealth] = useState<{
    ok: boolean;
    result: string;
    size_bytes: number;
    user_count: number;
    product_count: number;
    checked_at: string;
  } | null>(null);
  const [checkingHealth, setCheckingHealth] = useState(false);

  const onlineUrl = typeof window !== 'undefined' ? window.location.origin : '';

  const load = useCallback(async () => {
    try {
      const [bRes, cRes] = await Promise.all([
        api<{ backups: BackupRecord[]; pending_unsynced_count: number }>('/backups'),
        api<{
          configured: boolean;
          last_push_at: string | null;
          last_restore_at: string | null;
          last_checksum?: string | null;
          synced_uploads_count?: number;
          last_error: string | null;
          pushing: boolean;
        }>('/backups/cloud-snapshot/status').catch(() => null),
      ]);
      setBackups(bRes.backups);
      setPendingCount(bRes.pending_unsynced_count);
      if (cRes) {
        setCloudSnap(cRes);
        if (cRes.configured) {
          api<{ items: Array<{ filename: string; updated_at: string | null; size_bytes: number }> }>('/backups/cloud-history')
            .then((hRes) => setCloudHistory(hRes.items || []))
            .catch(() => {});
        } else {
          setCloudHistory([]);
        }
      }
    } catch (err) {
      notify('error', err instanceof Error ? err.message : 'Failed to load backups.');
    }
  }, []);

  async function handleCheckDbHealth() {
    setCheckingHealth(true);
    try {
      const res = await api<{
        ok: boolean;
        result: string;
        size_bytes: number;
        user_count: number;
        product_count: number;
        checked_at: string;
      }>('/backups/health');
      setDbHealth(res);
      if (res.ok) {
        notify('success', `Database integrity verified: Healthy (${formatBytes(res.size_bytes)}, ${res.user_count} users, ${res.product_count} products).`);
      } else {
        notify('error', `Database integrity warning: ${res.result}`);
      }
    } catch (err) {
      notify('error', err instanceof Error ? err.message : 'Could not verify database health.');
    } finally {
      setCheckingHealth(false);
    }
  }

  async function handleRestoreCloudHistory() {
    if (!historyRestoreTarget) return;
    setRestoringHistory(true);
    try {
      const res = await api<{ ok: boolean; message: string }>('/backups/cloud-history/restore', {
        method: 'POST',
        body: JSON.stringify({ filename: historyRestoreTarget.filename }),
      });
      notify('success', res.message);
      setHistoryRestoreTarget(null);
      load();
    } catch (err) {
      notify('error', err instanceof Error ? err.message : 'Cloud history restore failed.');
    } finally {
      setRestoringHistory(false);
    }
  }

  async function handlePushCloudNow() {
    setPushingCloud(true);
    try {
      const res = await api<{ ok: boolean; message: string; status: typeof cloudSnap }>(
        '/backups/cloud-snapshot/push',
        { method: 'POST' }
      );
      if (res.status) setCloudSnap(res.status);
      notify('success', res.message);
      load();
    } catch (err) {
      notify('error', err instanceof Error ? err.message : 'Cloud save failed.');
    } finally {
      setPushingCloud(false);
    }
  }

  async function handleUploadRestore(file: File) {
    setUploadingRestore(true);
    try {
      const res = await uploadBackupArchive(file);
      notify('success', res.message);
      load();
    } catch (err) {
      notify('error', err instanceof Error ? err.message : 'Upload restore failed.');
    } finally {
      setUploadingRestore(false);
    }
  }

  useEffect(() => {
    load();
  }, [load]);

  async function createBackup() {
    try {
      await api('/backups/create', { method: 'POST', body: JSON.stringify({ notes }) });
      setNotes('');
      notify('success', 'SQLite snapshot backup completed.');
      load();
    } catch (err) {
      notify('error', err instanceof Error ? err.message : 'Backup failed.');
    }
  }

  async function downloadCompleteArchive() {
    setDownloadingArchive(true);
    try {
      const stamp = new Date().toISOString().slice(0, 10);
      const { exportToken: token } = await downloadProtectedFile(
        '/backups/export-complete-archive',
        `EAN-Event-Complete-Data-${stamp}.zip`
      );
      if (token) {
        setExportToken(token);
        setExportedAt(new Date().toLocaleTimeString());
      }
      notify('success', 'Complete company data archive (.zip: JSON + Excel + SQLite + Uploads) downloaded.');
      load();
    } catch (err) {
      notify('error', err instanceof Error ? err.message : 'Complete archive download failed.');
    } finally {
      setDownloadingArchive(false);
    }
  }

  async function handleFreshStart(e: React.FormEvent) {
    e.preventDefault();
    if (!exportToken) {
      notify('error', 'Mandatory backup required: Please download the complete data archive (.zip) first.');
      return;
    }
    setResetting(true);
    try {
      const res = await api<{
        ok: boolean;
        wiped_all_users?: boolean;
        safety_backup_filename: string;
        message: string;
      }>('/system/fresh-start', {
        method: 'POST',
        body: JSON.stringify({
          password: resetPassword,
          confirmation: resetConfirmText.trim(),
          export_token: exportToken,
          remove_other_users: wipeSuperAdmin ? true : removeOtherUsers,
          wipe_super_admin: wipeSuperAdmin,
          reset_company_settings: wipeSuperAdmin ? true : resetSettings,
        }),
      });
      notify('success', `${res.message} Safety backup: ${res.safety_backup_filename}`);
      setResetOpen(false);
      setResetPassword('');
      setResetConfirmText('');
      setRemoveOtherUsers(false);
      setWipeSuperAdmin(false);
      setResetSettings(false);
      setExportToken(null);
      setExportedAt(null);
      if (res.wiped_all_users && onFullWipeComplete) {
        onFullWipeComplete();
        return;
      }
      load();
    } catch (err) {
      notify('error', err instanceof Error ? err.message : 'Fresh start reset failed.');
    } finally {
      setResetting(false);
    }
  }

  async function copyOnlineUrl() {
    try {
      await navigator.clipboard.writeText(onlineUrl);
      notify('success', 'Online access URL copied. Share it with authorized users on any network.');
    } catch {
      notify('info', `Share URL: ${onlineUrl}`);
    }
  }

  async function handleRestore() {
    if (!restoreTarget) return;
    try {
      await api('/backups/restore', { method: 'POST', body: JSON.stringify({ filename: restoreTarget.filename }) });
      notify('success', 'Database restored. A pre-restore safety backup was saved automatically.');
      setRestoreTarget(null);
      load();
    } catch (err) {
      notify('error', err instanceof Error ? err.message : 'Restore failed.');
    }
  }

  return (
    <div className="space-y-5">
      <SectionHeader
        title={t(lang, 'navBackup')}
        subtitle="Online multi-network access, complete company data export (.zip), atomic SQLite backups, restore, and safe Fresh Start reset."
      />

      {/* Online Multi-Network Sharing Card */}
      <Surface className="p-5 flex flex-wrap items-center justify-between gap-4 border-l-4 border-l-emerald-600">
        <div className="flex items-start gap-3">
          <div className="p-2 rounded bg-emerald-50 text-emerald-700 shrink-0">
            <Globe className="w-5 h-5" />
          </div>
          <div>
            <h3 className="text-sm font-semibold text-slate-900">
              {lang === 'ar' ? 'الوصول السحابي عبر الإنترنت من عدة أجهزة' : 'Online Multi-Network Access (Shared Live Database)'}
            </h3>
            <p className="text-xs text-slate-500 mt-0.5 max-w-2xl">
              {lang === 'ar'
                ? 'يمكن للموظفين والمديرين الدخول من أي شبكة أو جهاز باستخدام هذا الرابط مع تحديث فوري للبيانات.'
                : 'Any authorized computer from any office, Wi-Fi, or mobile network can sign in simultaneously using this online URL. Every change updates live across all connected screens.'}
            </p>
            <div className="mt-2 font-mono text-xs text-slate-800 bg-slate-100 inline-flex items-center gap-2 px-2.5 py-1 rounded">
              <span>{onlineUrl}</span>
            </div>
          </div>
        </div>
        <Button variant="secondary" size="sm" onClick={copyOnlineUrl}>
          <Copy className="w-4 h-4" />
          <span>Copy Online Link</span>
        </Button>
      </Surface>

      {/* Auto Cloud Persistence Across Redeploys & Feature Updates */}
      <Surface className={`p-5 space-y-4 border-l-4 ${cloudSnap?.configured ? 'border-l-blue-600' : 'border-l-amber-500'}`}>
        <div className="flex flex-wrap items-center justify-between gap-4">
          <div className="flex items-start gap-3">
            <div className={`p-2 rounded shrink-0 ${cloudSnap?.configured ? 'bg-blue-50 text-blue-700' : 'bg-amber-50 text-amber-700'}`}>
              <Cloud className="w-5 h-5" />
            </div>
            <div>
              <h3 className="text-sm font-semibold text-slate-900">
                {cloudSnap?.configured
                  ? 'Auto Cloud Persistence: Connected (Zero Data Loss on Updates)'
                  : 'Auto Cloud Persistence: Not Configured Yet'}
              </h3>
              <p className="text-xs text-slate-500 mt-0.5 max-w-2xl">
                {cloudSnap?.configured
                  ? `Database, uploaded invoices, and 30-day daily rollback copies are saved privately and restored automatically after every update or restart. Last saved: ${cloudSnap.last_push_at ? formatDateTime(cloudSnap.last_push_at) : 'Waiting for first save'}.`
                  : 'To keep ALL old data (Admin, Users, Products, POs, Payments, Stock, and uploaded invoices) automatically across every Render update on the free plan, add SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY in Render Environment Variables (free at supabase.com).'}
              </p>
              {cloudSnap?.last_error && (
                <p className="text-xs text-rose-600 mt-1">Last notice: {cloudSnap.last_error}</p>
              )}
            </div>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <Button variant="secondary" size="sm" onClick={handleCheckDbHealth} disabled={checkingHealth}>
              <ShieldCheck className="w-4 h-4" />
              <span>{checkingHealth ? 'Checking…' : 'Verify DB Health'}</span>
            </Button>
            {cloudSnap?.configured && (
              <Button variant="primary" size="sm" onClick={handlePushCloudNow} disabled={pushingCloud}>
                <Cloud className="w-4 h-4" />
                <span>{pushingCloud ? 'Saving…' : 'Save to Cloud Now'}</span>
              </Button>
            )}
          </div>
        </div>

        {(cloudSnap?.configured || dbHealth) && (
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3 pt-3 border-t border-slate-100 text-xs">
            <div className="p-2.5 rounded bg-slate-50 border border-slate-200/70">
              <div className="text-slate-500">Integrity Checksum</div>
              <div className="mt-1 font-mono font-medium text-slate-800 flex items-center gap-1.5">
                <CheckCircle2 className={`w-3.5 h-3.5 ${cloudSnap?.last_checksum ? 'text-emerald-600' : 'text-slate-400'}`} />
                <span>{cloudSnap?.last_checksum ? `${cloudSnap.last_checksum.slice(0, 12)}…` : 'Ready on save'}</span>
              </div>
            </div>
            <div className="p-2.5 rounded bg-slate-50 border border-slate-200/70">
              <div className="text-slate-500">Synced Invoices &amp; Files</div>
              <div className="mt-1 font-medium text-slate-800">
                {cloudSnap?.configured ? `${cloudSnap.synced_uploads_count ?? 0} attachment(s)` : 'Local only'}
              </div>
            </div>
            <div className="p-2.5 rounded bg-slate-50 border border-slate-200/70">
              <div className="text-slate-500">Scheduled Auto-Backup</div>
              <div className="mt-1 font-medium text-emerald-700">Active (14 snapshots kept)</div>
            </div>
            <div className="p-2.5 rounded bg-slate-50 border border-slate-200/70">
              <div className="text-slate-500">Database Health</div>
              <div className={`mt-1 font-medium ${dbHealth ? (dbHealth.ok ? 'text-emerald-700' : 'text-rose-600') : 'text-slate-700'}`}>
                {dbHealth
                  ? `${dbHealth.ok ? 'Healthy' : 'Check Needed'} · ${formatBytes(dbHealth.size_bytes)}`
                  : 'Click Verify DB Health'}
              </div>
            </div>
          </div>
        )}
      </Surface>

      {/* Complete Data Export, Upload Restore & Fresh Start Controls */}
      <div className="grid grid-cols-1 lg:grid-cols-3 gap-5">
        <Surface className="p-5 space-y-3">
          <h3 className="text-sm font-semibold text-slate-900">Download Complete Company Data (.zip)</h3>
          <p className="text-xs text-slate-500">
            Exports 100% of company records in one downloadable archive: JSON, multi-sheet Excel (<code>.xlsx</code>), SQLite snapshot (<code>.sqlite</code>), and all uploaded attachments (<code>uploads/</code>).
          </p>
          <Button variant="primary" size="sm" onClick={downloadCompleteArchive} disabled={downloadingArchive}>
            <Download className="w-4 h-4" />
            <span>{downloadingArchive ? 'Preparing Archive…' : 'Download Complete Data (.zip)'}</span>
          </Button>
        </Surface>

        <Surface className="p-5 space-y-3">
          <h3 className="text-sm font-semibold text-slate-900">Upload &amp; Restore Backup (.zip / .sqlite)</h3>
          <p className="text-xs text-slate-500">
            Bring back 100% of old data (Admin, Users, Products, Stock, Settings, and attachments) from a saved archive after any update or move to a new server.
          </p>
          <label className="inline-flex items-center gap-2 px-3 py-1.5 rounded-md border border-slate-300 bg-white text-xs font-medium text-slate-800 hover:bg-slate-50 cursor-pointer">
            <Upload className="w-4 h-4" />
            <span>{uploadingRestore ? 'Restoring…' : 'Choose .zip or .sqlite'}</span>
            <input
              type="file"
              accept=".zip,.sqlite,.db"
              className="hidden"
              disabled={uploadingRestore}
              onChange={(e) => {
                const f = e.target.files?.[0];
                e.target.value = '';
                if (f) handleUploadRestore(f);
              }}
            />
          </label>
        </Surface>

        {isSuperAdmin && (
          <Surface className="p-5 space-y-3 border-rose-200 bg-rose-50/30">
            <h3 className="text-sm font-semibold text-rose-900">Fresh Start — Clear Data &amp; Begin Cleanly</h3>
            <p className="text-xs text-rose-800">
              Requires downloading the complete data archive first (mandatory). Clears all company records, attachments, and optionally <strong>ALL accounts including Admin &amp; Super Admin</strong> so you can start completely fresh from the Setup screen.
            </p>
            <Button variant="secondary" size="sm" className="border-rose-300 text-rose-700 hover:bg-rose-100" onClick={() => setResetOpen(true)}>
              <Trash2 className="w-4 h-4" />
              <span>Fresh Start / Reset All Data</span>
            </Button>
          </Surface>
        )}
      </div>

      {pendingCount > 0 && (
        <div className="p-4 rounded-lg border border-amber-200 bg-amber-50 flex items-start gap-3 text-xs text-amber-900">
          <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5 text-amber-700" />
          <span>
            <strong>Unsynchronized data warning:</strong> There are <strong>{pendingCount}</strong> pending local record(s) not yet synchronized to the cloud. If this computer is damaged before syncing or backing up externally, those changes may be lost.
          </span>
        </div>
      )}

      <Surface className="p-5 flex flex-wrap items-end gap-3">
        <div className="flex-1 min-w-[240px]">
          <Field label="Backup Label / Note (optional)">
            <Input value={notes} onChange={(e) => setNotes(e.target.value)} placeholder="End-of-day backup" />
          </Field>
        </div>
        <Button variant="primary" onClick={createBackup}>Create Manual Backup</Button>
      </Surface>

      <Surface className="overflow-hidden">
        {backups.length === 0 ? (
          <EmptyState title="No backups created yet" description="Run your first manual SQLite backup above." />
        ) : (
          <TableShell>
            <thead>
              <tr>
                <Th>Filename</Th>
                <Th>Type</Th>
                <Th align="end">Size</Th>
                <Th align="end">Unsynced at Backup</Th>
                <Th>Created By</Th>
                <Th>Timestamp</Th>
                <Th align="end">Actions</Th>
              </tr>
            </thead>
            <tbody>
              {backups.map((b) => (
                <tr key={b.id} className="hover:bg-slate-50">
                  <Td className="font-mono text-xs">{b.filename}</Td>
                  <Td className="text-xs capitalize">{b.backup_type.replace('_', ' ')}</Td>
                  <Td align="end" className="font-mono text-xs">{formatBytes(b.size_bytes)}</Td>
                  <Td align="end" className="font-mono text-xs">{b.pending_unsynced_count}</Td>
                  <Td className="text-xs">{b.created_by_name}</Td>
                  <Td className="text-xs font-mono text-slate-500">{formatDateTime(b.created_at)}</Td>
                  <Td align="end">
                    <div className="flex justify-end gap-1">
                      <Button variant="ghost" size="sm" onClick={() => downloadProtectedFile(`/backups/${encodeURIComponent(b.filename)}/download`, b.filename)}>
                        <Download className="w-3.5 h-3.5" /> Download
                      </Button>
                      <Button variant="secondary" size="sm" onClick={() => setRestoreTarget(b)}>
                        <RotateCcw className="w-3.5 h-3.5" /> Restore
                      </Button>
                    </div>
                  </Td>
                </tr>
              ))}
            </tbody>
          </TableShell>
        )}
      </Surface>

      {cloudSnap?.configured && cloudHistory.length > 0 && (
        <Surface className="overflow-hidden">
          <div className="p-4 border-b border-slate-200 flex items-center gap-2.5">
            <History className="w-4 h-4 text-blue-700" />
            <div>
              <h3 className="text-sm font-semibold text-slate-900">Daily Cloud History (Last 30 Days)</h3>
              <p className="text-xs text-slate-500">
                Automatic daily recovery points stored safely in your private cloud vault.
              </p>
            </div>
          </div>
          <TableShell>
            <thead>
              <tr>
                <Th>Snapshot Date File</Th>
                <Th align="end">Size</Th>
                <Th>Last Updated</Th>
                {isSuperAdmin && <Th align="end">Action</Th>}
              </tr>
            </thead>
            <tbody>
              {cloudHistory.map((item) => (
                <tr key={item.filename} className="hover:bg-slate-50">
                  <Td className="font-mono text-xs">{item.filename}</Td>
                  <Td align="end" className="font-mono text-xs">
                    {item.size_bytes > 0 ? formatBytes(item.size_bytes) : '—'}
                  </Td>
                  <Td className="text-xs font-mono text-slate-500">
                    {item.updated_at ? formatDateTime(item.updated_at) : '—'}
                  </Td>
                  {isSuperAdmin && (
                    <Td align="end">
                      <Button
                        variant="secondary"
                        size="sm"
                        disabled={restoringHistory}
                        onClick={() => setHistoryRestoreTarget(item)}
                      >
                        <RotateCcw className="w-3.5 h-3.5" /> Restore Day
                      </Button>
                    </Td>
                  )}
                </tr>
              ))}
            </tbody>
          </TableShell>
        </Surface>
      )}

      <ConfirmDialog
        open={Boolean(restoreTarget)}
        title="Restore Database from Backup"
        description={`Restore "${restoreTarget?.filename}"? A safety snapshot of the current database will be created first.`}
        confirmLabel="Restore Now"
        danger
        onConfirm={handleRestore}
        onClose={() => setRestoreTarget(null)}
      />

      <ConfirmDialog
        open={Boolean(historyRestoreTarget)}
        title="Restore from Daily Cloud History"
        description={`Restore your database back to "${historyRestoreTarget?.filename}"? A local pre-restore safety backup will be saved first so you can undo if needed.`}
        confirmLabel={restoringHistory ? 'Restoring…' : 'Restore This Day'}
        danger
        onConfirm={handleRestoreCloudHistory}
        onClose={() => setHistoryRestoreTarget(null)}
      />

      <Modal
        open={resetOpen}
        onClose={() => setResetOpen(false)}
        title="Fresh Start — Reset All Company Data"
        subtitle="Mandatory backup download required before wiping data. An automatic server snapshot is also created."
        width="max-w-lg"
      >
        <form onSubmit={handleFreshStart} className="space-y-4">
          <div className={`p-3.5 rounded border text-xs space-y-2.5 ${exportToken ? 'border-emerald-300 bg-emerald-50 text-emerald-900' : 'border-amber-300 bg-amber-50 text-amber-950'}`}>
            <p className="font-semibold">
              {exportToken
                ? `Step 1 Complete — Complete archive downloaded at ${exportedAt}`
                : 'Step 1 (Mandatory) — Download Complete Data Archive (.zip) first'}
            </p>
            <p>
              Includes all records in JSON, multi-sheet Excel (<code>.xlsx</code>), SQLite (<code>.sqlite</code>), and uploaded attachments. The reset button below stays locked until you download this archive.
            </p>
            <Button
              type="button"
              variant={exportToken ? 'secondary' : 'primary'}
              size="sm"
              onClick={downloadCompleteArchive}
              disabled={downloadingArchive}
            >
              <Download className="w-4 h-4" />
              <span>
                {downloadingArchive
                  ? 'Preparing Complete Archive…'
                  : exportToken
                    ? 'Download Complete Data Again (.zip)'
                    : 'Download Complete Data (.zip)'}
              </span>
            </Button>
          </div>

          <div className="space-y-2 text-xs text-slate-700">
            <label className="flex items-start gap-2">
              <input
                type="checkbox"
                checked={wipeSuperAdmin || removeOtherUsers}
                disabled={wipeSuperAdmin}
                onChange={(e) => setRemoveOtherUsers(e.target.checked)}
                className="mt-0.5"
              />
              <span>Remove all Managers, Admins, and Users (keep only my Super Admin account)</span>
            </label>
            <label className="flex items-start gap-2 p-2 rounded border border-rose-200 bg-rose-50/70 text-rose-900 font-medium">
              <input
                type="checkbox"
                checked={wipeSuperAdmin}
                onChange={(e) => {
                  const checked = e.target.checked;
                  setWipeSuperAdmin(checked);
                  if (checked) {
                    setRemoveOtherUsers(true);
                    setResetSettings(true);
                  }
                }}
                className="mt-0.5"
              />
              <span>Also delete ALL accounts including Admin &amp; Super Admin and return to First-Time Setup</span>
            </label>
            <label className="flex items-start gap-2">
              <input
                type="checkbox"
                checked={wipeSuperAdmin || resetSettings}
                disabled={wipeSuperAdmin}
                onChange={(e) => setResetSettings(e.target.checked)}
                className="mt-0.5"
              />
              <span>Reset company name, VAT rate, and policy settings back to defaults</span>
            </label>
          </div>

          <Field label="Current Super Admin Password" required>
            <Input
              type="password"
              value={resetPassword}
              onChange={(e) => setResetPassword(e.target.value)}
              required
            />
          </Field>
          <Field label='Type "RESET" exactly to confirm' required>
            <Input
              value={resetConfirmText}
              onChange={(e) => setResetConfirmText(e.target.value)}
              placeholder="RESET"
              className="font-mono"
              required
            />
          </Field>
          <div className="flex justify-end gap-2 pt-2">
            <Button type="button" variant="secondary" onClick={() => setResetOpen(false)}>
              {t(lang, 'cancel')}
            </Button>
            <Button
              type="submit"
              variant="primary"
              className="bg-rose-600 hover:bg-rose-700 border-rose-700"
              disabled={!exportToken || resetting || resetConfirmText.trim() !== 'RESET' || !resetPassword}
            >
              {resetting
                ? 'Resetting…'
                : wipeSuperAdmin
                  ? 'Wipe Everything & Restart Setup'
                  : 'Confirm Fresh Start'}
            </Button>
          </div>
        </form>
      </Modal>
    </div>
  );
}

export function AuditLogsView({ lang }: { lang: Language }) {
  const [logs, setLogs] = useState<AuditLog[]>([]);
  const [search, setSearch] = useState('');
  const [moduleFilter, setModuleFilter] = useState('all');
  const [selected, setSelected] = useState<AuditLog | null>(null);

  useEffect(() => {
    api<{ logs: AuditLog[] }>(`/audit-logs?module=${moduleFilter}&search=${encodeURIComponent(search)}&limit=150`)
      .then((res) => setLogs(res.logs))
      .catch(() => {});
  }, [moduleFilter, search]);

  return (
    <div className="space-y-5">
      <SectionHeader
        title={t(lang, 'navAudit')}
        subtitle="Permanent, immutable trail of logins, approvals, GRNs, payments, reversals, permission edits, and backups."
      />
      <Surface className="overflow-hidden">
        <div className="p-4 border-b border-slate-200 flex flex-wrap gap-3">
          <Input className="max-w-xs" placeholder="Search action, actor, device, ID..." value={search} onChange={(e) => setSearch(e.target.value)} />
          <Select className="w-48" value={moduleFilter} onChange={(e) => setModuleFilter(e.target.value)}>
            <option value="all">All Modules</option>
            <option value="Auth">Auth</option>
            <option value="Users">Users</option>
            <option value="Roles">Roles</option>
            <option value="Products">Products</option>
            <option value="Suppliers">Suppliers</option>
            <option value="Purchase Orders">Purchase Orders</option>
            <option value="Goods Receiving">Goods Receiving</option>
            <option value="Payments">Payments</option>
            <option value="Inventory">Inventory</option>
            <option value="Backup">Backup</option>
            <option value="Sync">Sync</option>
            <option value="Devices">Devices</option>
          </Select>
        </div>
        <TableShell>
          <thead>
            <tr>
              <Th>Timestamp</Th>
              <Th>Actor</Th>
              <Th>Role</Th>
              <Th>Device</Th>
              <Th>Module</Th>
              <Th>Action</Th>
              <Th align="end">Details</Th>
            </tr>
          </thead>
          <tbody>
            {logs.map((log) => (
              <tr key={log.id} className="hover:bg-slate-50">
                <Td className="font-mono text-xs text-slate-500 whitespace-nowrap">{formatDateTime(log.created_at)}</Td>
                <Td className="text-xs font-medium text-slate-900">{log.user_name}</Td>
                <Td className="text-xs text-slate-600">{log.user_role}</Td>
                <Td className="font-mono text-xs text-slate-500">{log.device_id}</Td>
                <Td className="text-xs">{log.module}</Td>
                <Td className="font-mono text-xs text-slate-800">{log.action}</Td>
                <Td align="end">
                  <Button variant="ghost" size="sm" onClick={() => setSelected(log)}>Inspect</Button>
                </Td>
              </tr>
            ))}
          </tbody>
        </TableShell>
      </Surface>

      <Modal open={Boolean(selected)} onClose={() => setSelected(null)} title={selected ? `Audit Entry — ${selected.action}` : ''} width="max-w-2xl">
        {selected && (
          <div className="space-y-4 text-xs">
            <div className="grid grid-cols-2 gap-3 pb-3 border-b border-slate-200">
              <div><span className="text-slate-500 block">Actor</span><strong>{selected.user_name} ({selected.user_role})</strong></div>
              <div><span className="text-slate-500 block">Device</span><span className="font-mono">{selected.device_id}</span></div>
              <div><span className="text-slate-500 block">Record ID</span><span className="font-mono">{selected.record_id || '—'}</span></div>
              <div><span className="text-slate-500 block">Approval / Reason</span><span>{selected.approval_details || '—'}</span></div>
            </div>
            <div>
              <span className="font-medium text-slate-700 block mb-1">Previous Value</span>
              <pre className="p-3 bg-slate-50 border border-slate-200 rounded font-mono text-[11px] overflow-x-auto max-h-40">{selected.previous_value || 'null'}</pre>
            </div>
            <div>
              <span className="font-medium text-slate-700 block mb-1">New Value</span>
              <pre className="p-3 bg-slate-50 border border-slate-200 rounded font-mono text-[11px] overflow-x-auto max-h-40">{selected.new_value || 'null'}</pre>
            </div>
          </div>
        )}
      </Modal>
    </div>
  );
}

export function SettingsDesktopView({
  user,
  lang,
  settings,
  onSettingsUpdated,
  notify,
}: {
  user: AuthUser;
  lang: Language;
  settings: CompanySettings | null;
  onSettingsUpdated: () => void;
  notify: (type: 'success' | 'error' | 'info', text: string) => void;
}) {
  const canManage = user.role === 'super_admin' || user.permissions.includes('settings.manage');
  const [compEn, setCompEn] = useState(settings?.company_name || '');
  const [compAr, setCompAr] = useState(settings?.company_name_ar || '');
  const [currency, setCurrency] = useState(settings?.currency || 'SAR');
  const [vatNum, setVatNum] = useState(settings?.vat_number || '');
  const [vatRate, setVatRate] = useState(String(settings?.vat_rate ?? 15));
  const [allowNeg, setAllowNeg] = useState(settings?.allow_negative_stock === 1);
  const [reqPayAppr, setReqPayAppr] = useState(settings?.require_payment_approval === 1);
  const [reqIssAppr, setReqIssAppr] = useState(settings?.require_stock_issue_approval === 1);
  const [backupFreq, setBackupFreq] = useState(String(settings?.backup_frequency_hours ?? 24));

  const [artifacts, setArtifacts] = useState<Array<{ id: string; label: string; path: string; exists: boolean }>>([]);
  const [previewDoc, setPreviewDoc] = useState<{ label: string; path: string; content: string } | null>(null);
  const [manualOpen, setManualOpen] = useState(false);

  useEffect(() => {
    if (settings) {
      setCompEn(settings.company_name);
      setCompAr(settings.company_name_ar);
      setCurrency(settings.currency);
      setVatNum(settings.vat_number);
      setVatRate(String(settings.vat_rate));
      setAllowNeg(settings.allow_negative_stock === 1);
      setReqPayAppr(settings.require_payment_approval === 1);
      setReqIssAppr(settings.require_stock_issue_approval === 1);
      setBackupFreq(String(settings.backup_frequency_hours));
    }
  }, [settings]);

  useEffect(() => {
    api<{ files: Array<{ id: string; label: string; path: string; exists: boolean }> }>('/delivery/files')
      .then((res) => setArtifacts(res.files))
      .catch(() => {});
  }, []);

  async function saveSettings(e: React.FormEvent) {
    e.preventDefault();
    try {
      await api('/settings', {
        method: 'PUT',
        body: JSON.stringify({
          company_name: compEn,
          company_name_ar: compAr,
          currency,
          vat_number: vatNum,
          vat_rate: Number(vatRate),
          allow_negative_stock: allowNeg,
          require_payment_approval: reqPayAppr,
          require_stock_issue_approval: reqIssAppr,
          backup_frequency_hours: Number(backupFreq),
        }),
      });
      notify('success', 'Company settings saved.');
      onSettingsUpdated();
    } catch (err) {
      notify('error', err instanceof Error ? err.message : 'Failed to save settings.');
    }
  }

  async function viewArtifact(id: string) {
    const res = await api<{ label: string; path: string; content: string }>(`/delivery/files/${id}`);
    setPreviewDoc(res);
  }

  return (
    <div className="space-y-6">
      <SectionHeader
        title={t(lang, 'navSettings')}
        subtitle="Company policies, approval controls, Supabase PostgreSQL schema, Electron Windows packaging files, and runbooks."
      />

      <Surface className="p-6">
        <h3 className="text-sm font-semibold text-slate-900 mb-4">Company & Policy Controls</h3>
        <form onSubmit={saveSettings} className="space-y-4">
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-4">
            <Field label="Company Name (English)"><Input value={compEn} onChange={(e) => setCompEn(e.target.value)} disabled={!canManage} /></Field>
            <Field label="Company Name (Arabic)"><Input value={compAr} onChange={(e) => setCompAr(e.target.value)} dir="rtl" disabled={!canManage} /></Field>
            <Field label="Currency"><Input value={currency} onChange={(e) => setCurrency(e.target.value.toUpperCase())} disabled={!canManage} /></Field>
            <Field label="VAT Number"><Input value={vatNum} onChange={(e) => setVatNum(e.target.value)} disabled={!canManage} /></Field>
            <Field label="Default VAT Rate (%)"><Input type="number" step="0.1" value={vatRate} onChange={(e) => setVatRate(e.target.value)} disabled={!canManage} /></Field>
            <Field label="Auto Backup Frequency (Hours)"><Input type="number" min="1" value={backupFreq} onChange={(e) => setBackupFreq(e.target.value)} disabled={!canManage} /></Field>
          </div>
          <div className="space-y-2 pt-2 text-xs text-slate-700">
            <label className="flex items-center gap-2">
              <input type="checkbox" checked={reqPayAppr} onChange={(e) => setReqPayAppr(e.target.checked)} disabled={!canManage} />
              <span>Require approval before any payment can be marked completed</span>
            </label>
            <label className="flex items-center gap-2">
              <input type="checkbox" checked={reqIssAppr} onChange={(e) => setReqIssAppr(e.target.checked)} disabled={!canManage} />
              <span>Require approval before stock issues or transfers deduct inventory</span>
            </label>
            <label className="flex items-center gap-2">
              <input type="checkbox" checked={allowNeg} onChange={(e) => setAllowNeg(e.target.checked)} disabled={!canManage} />
              <span>Allow negative stock exception (Super Admin only; disabled by default)</span>
            </label>
          </div>
          {canManage && (
            <div className="pt-2">
              <Button type="submit" variant="primary" size="sm">Save Settings</Button>
            </div>
          )}
        </form>
      </Surface>

      <Surface className="p-6 flex flex-wrap items-center justify-between gap-4 border-l-4 border-l-blue-700">
        <div className="flex items-start gap-3">
          <div className="p-2 rounded bg-blue-50 text-blue-700 shrink-0">
            <BookOpen className="w-5 h-5" />
          </div>
          <div>
            <h3 className="text-sm font-semibold text-slate-900">
              Illustrated A–Z User Manual (বাংলা · English · العربية)
            </h3>
            <p className="text-xs text-slate-500 mt-0.5 max-w-2xl">
              Complete trilingual step-by-step guide with 5 embedded diagrams covering offline Windows installation, serverless P2P Mesh sync, RBAC permissions, PO → GRN → Stock → Payment workflow, backup, and troubleshooting. Open to filter language or click <strong>Save / Print as PDF</strong>.
            </p>
          </div>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <Button variant="primary" size="sm" onClick={() => setManualOpen(true)}>
            <BookOpen className="w-4 h-4" />
            <span>Open &amp; Save as PDF</span>
          </Button>
          <a
            href="/docs/Mizan-ERP-Manual-BN-EN-AR.html"
            download="Mizan-ERP-Manual-BN-EN-AR.html"
            className="inline-flex items-center gap-2 px-3 py-1.5 rounded-md border border-slate-300 bg-white text-xs font-medium text-slate-800 hover:bg-slate-50"
          >
            <Download className="w-4 h-4" />
            <span>Download Offline Copy</span>
          </a>
        </div>
      </Surface>

      <Surface className="p-6 flex flex-wrap items-center justify-between gap-4 border-l-4 border-l-emerald-600">
        <div className="flex items-start gap-3">
          <div className="p-2 rounded bg-emerald-50 text-emerald-700 shrink-0">
            <Download className="w-5 h-5" />
          </div>
          <div>
            <h3 className="text-sm font-semibold text-slate-900">
              Instant Windows Desktop App Installer (Shared Live Cloud Database)
            </h3>
            <p className="text-xs text-slate-500 mt-0.5 max-w-2xl">
              Download and double-click <code>Install-EAN-Event-Desktop.bat</code> on any Windows 10/11 PC. It instantly adds <strong>EAN Event</strong> to your Desktop &amp; Start Menu as a standalone app window with <strong>zero Node.js setup</strong>, connected directly to the <strong>same live cloud database</strong> as this website.
            </p>
          </div>
        </div>
        <a
          href={`/api/delivery/windows-shortcut?url=${encodeURIComponent(typeof window !== 'undefined' ? window.location.origin : '')}`}
          download="Install-EAN-Event-Desktop.bat"
          className="inline-flex items-center gap-2 px-4 py-2 rounded-md bg-emerald-700 text-xs font-medium text-white hover:bg-emerald-800 whitespace-nowrap"
        >
          <Download className="w-4 h-4" />
          <span>Download Windows Installer (.bat)</span>
        </a>
      </Surface>

      <Surface className="overflow-hidden">
        <div className="px-6 py-4 border-b border-slate-200 flex flex-wrap items-center justify-between gap-4">
          <div>
            <h3 className="text-sm font-semibold text-slate-900">Developer Source Package &amp; Offline .exe Build Tools</h3>
            <p className="text-xs text-slate-500 mt-0.5">
              Source code only (no pre-compiled <code>.exe</code> inside the zip). Use <code>Build-Windows-EXE-Installer.bat</code> on Windows or GitHub Actions to compile a standalone offline <code>.exe</code> with a separate local database.
            </p>
          </div>
          {canManage && (
            <Button
              variant="secondary"
              size="sm"
              onClick={() => downloadProtectedFile('/delivery/download-package', 'EAN-Event-Source-Package.zip')}
            >
              <Download className="w-4 h-4" />
              <span>Download Source Package (.zip)</span>
            </Button>
          )}
        </div>
        <TableShell>
          <thead>
            <tr>
              <Th>Deliverable</Th>
              <Th>Repository Path</Th>
              <Th align="end">Actions</Th>
            </tr>
          </thead>
          <tbody>
            {artifacts.map((a) => (
              <tr key={a.id} className="hover:bg-slate-50">
                <Td className="font-medium text-xs text-slate-900">{a.label}</Td>
                <Td className="font-mono text-xs text-slate-500">{a.path}</Td>
                <Td align="end">
                  {a.exists && (
                    <div className="flex justify-end gap-1">
                      <Button variant="ghost" size="sm" onClick={() => viewArtifact(a.id)}>
                        <FileCode2 className="w-3.5 h-3.5" /> View
                      </Button>
                      <Button variant="secondary" size="sm" onClick={() => downloadProtectedFile(`/delivery/files/${a.id}?download=1`, a.path.split('/').pop() || 'file.txt')}>
                        <Download className="w-3.5 h-3.5" /> Download
                      </Button>
                    </div>
                  )}
                </Td>
              </tr>
            ))}
          </tbody>
        </TableShell>
      </Surface>

      <Modal open={Boolean(previewDoc)} onClose={() => setPreviewDoc(null)} title={previewDoc?.label || ''} subtitle={previewDoc?.path} width="max-w-4xl">
        <pre className="p-4 bg-slate-900 text-slate-100 rounded-md font-mono text-xs overflow-auto max-h-[65vh] leading-relaxed">
          {previewDoc?.content}
        </pre>
      </Modal>

      <Modal
        open={manualOpen}
        onClose={() => setManualOpen(false)}
        title="EAN Event — Illustrated A–Z User Manual (বাংলা · English · العربية)"
        subtitle="Filter language or click 'Save / Print as PDF' inside the guide to export a crisp A4 PDF."
        width="max-w-6xl"
      >
        <div className="w-full h-[72vh] border border-slate-200 rounded overflow-hidden bg-slate-100">
          <iframe
            src="/docs/Mizan-ERP-Manual-BN-EN-AR.html"
            title="EAN Event Trilingual Illustrated Manual"
            className="w-full h-full border-0"
          />
        </div>
      </Modal>
    </div>
  );
}
