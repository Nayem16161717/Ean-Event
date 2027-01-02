import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import { Router } from 'express';
import { z } from 'zod';
import JSZip from 'jszip';
import * as XLSX from 'xlsx';
import { emitUiEvent } from '../p2p.ts';
import {
  getCloudSnapshotStatus,
  isValidSqliteBuffer,
  listCloudHistory,
  pushSnapshotToCloud,
  restoreFromCloudHistory,
} from '../cloudSnapshot.ts';
import {
  BACKUPS_DIR,
  DB_PATH,
  UPLOADS_DIR,
  backupDatabase,
  closeDb,
  enqueueSyncEvent,
  getDb,
  getLocalDeviceInfo,
  newId,
  nextSequenceNumber,
  nowIso,
  resolveSafeSubpath,
  restoreDatabaseFromFile,
  runDatabaseIntegrityCheck,
  withTransaction,
  writeAuditLog,
} from '../db.ts';
import {
  authenticate,
  canManageRole,
  computeUserPermissions,
  countActiveSuperAdmins,
  createSession,
  ensureCurrentDeviceRegistered,
  hashPassword,
  requirePermission,
  verifyBootstrapPasscode,
  verifyPassword,
} from '../auth.ts';
import {
  buildFullDatasetSnapshot,
  getSyncStatus,
  runIncrementalSync,
} from '../sync.ts';
import {
  ALL_PERMISSION_KEYS,
  PERMISSIONS,
  ROLE_RANK,
  type RoleKey,
} from '../../src/shared/permissions.ts';

export const adminRouter = Router();

// --- In-memory sliding-window rate limiter (protects public login/setup/reset routes) ---
const rateLimitBuckets = new Map<string, { count: number; resetAt: number }>();

function getClientIp(req: import('express').Request): string {
  const fwd = String(req.headers['x-forwarded-for'] || '').split(',')[0].trim();
  return fwd || req.socket.remoteAddress || 'unknown';
}

function consumeRateLimit(key: string, maxAttempts: number, windowMs: number): { allowed: boolean; retryAfterSec: number } {
  const now = Date.now();
  if (rateLimitBuckets.size > 5000) {
    for (const [k, v] of rateLimitBuckets.entries()) {
      if (v.resetAt <= now) rateLimitBuckets.delete(k);
    }
  }
  const existing = rateLimitBuckets.get(key);
  if (!existing || existing.resetAt <= now) {
    rateLimitBuckets.set(key, { count: 1, resetAt: now + windowMs });
    return { allowed: true, retryAfterSec: 0 };
  }
  if (existing.count >= maxAttempts) {
    return { allowed: false, retryAfterSec: Math.max(1, Math.ceil((existing.resetAt - now) / 1000)) };
  }
  existing.count += 1;
  return { allowed: true, retryAfterSec: 0 };
}

function clearRateLimit(key: string) {
  rateLimitBuckets.delete(key);
}

function matchesExpectedMagicBytes(buf: Buffer, mimeType: string): boolean {
  if (buf.length < 12) return false;
  switch (mimeType) {
    case 'image/png':
      return buf[0] === 0x89 && buf[1] === 0x50 && buf[2] === 0x4e && buf[3] === 0x47;
    case 'image/jpeg':
      return buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff;
    case 'image/webp':
      return buf.subarray(0, 4).toString('ascii') === 'RIFF' && buf.subarray(8, 12).toString('ascii') === 'WEBP';
    case 'application/pdf':
      return buf.subarray(0, 5).toString('ascii') === '%PDF-';
    default:
      return false;
  }
}

const roleKeySchema = z.enum([
  'super_admin',
  'manager',
  'procurement',
  'accounts',
  'store_keeper',
  'viewer',
]);

// --- Auth & Initial Setup ---
adminRouter.get('/auth/status', (_req, res) => {
  const db = getDb();
  const row = db.prepare(`SELECT COUNT(*) AS cnt FROM users`).get() as { cnt: number };
  const settings = db
    .prepare(`SELECT company_name, company_name_ar, currency FROM company_settings WHERE id = 1`)
    .get() as { company_name: string; company_name_ar: string; currency: string };
  const device = getLocalDeviceInfo();
  res.json({
    needsSetup: row.cnt === 0,
    passcodeRequired: Boolean(process.env.ERP_ADMIN_BOOTSTRAP_PASSCODE?.trim()),
    company: settings,
    deviceId: device.deviceId,
    deviceName: device.deviceName,
  });
});

adminRouter.post('/auth/bootstrap', (req, res) => {
  const rl = consumeRateLimit(`bootstrap:${getClientIp(req)}`, 10, 15 * 60 * 1000);
  if (!rl.allowed) {
    res.setHeader('Retry-After', String(rl.retryAfterSec));
    return res.status(429).json({ error: `Too many setup attempts. Try again in ${rl.retryAfterSec}s.` });
  }
  const schema = z.object({
    full_name: z.string().trim().min(2).max(120),
    username: z.string().trim().min(3).max(120).regex(/^[a-zA-Z0-9._@-]+$/),
    email: z.string().trim().email(),
    password: z.string().min(8).max(128),
    company_name: z.string().trim().min(2).max(160).optional(),
    company_name_ar: z.string().trim().max(160).optional(),
    currency: z.string().trim().min(2).max(8).optional(),
    bootstrap_passcode: z.string().optional(),
  });
  const parsed = schema.safeParse(req.body);
  if (!parsed.success) {
    return res.status(400).json({ error: parsed.error.issues[0]?.message || 'Invalid setup input.' });
  }
  if (!verifyBootstrapPasscode(parsed.data.bootstrap_passcode)) {
    return res.status(403).json({ error: 'Invalid bootstrap passcode.' });
  }

  try {
    const result = withTransaction((db) => {
      const existing = db.prepare(`SELECT COUNT(*) AS cnt FROM users`).get() as { cnt: number };
      if (existing.cnt > 0) {
        const err = new Error('Initial Super Admin setup has already been completed.') as Error & { status?: number };
        err.status = 409;
        throw err;
      }

      const ts = nowIso();
      const userId = newId();
      const device = getLocalDeviceInfo();

      if (parsed.data.company_name || parsed.data.company_name_ar || parsed.data.currency) {
        db.prepare(
          `UPDATE company_settings
           SET company_name = COALESCE(?, company_name),
               company_name_ar = COALESCE(?, company_name_ar),
               currency = COALESCE(?, currency),
               updated_at = ?
           WHERE id = 1`
        ).run(
          parsed.data.company_name ?? null,
          parsed.data.company_name_ar ?? null,
          parsed.data.currency ?? null,
          ts
        );
      }

      db.prepare(
        `INSERT INTO users (id, username, email, full_name, password_hash, role, status, last_login_at, version, device_id, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, 'super_admin', 'active', ?, 1, ?, ?, ?)`
      ).run(
        userId,
        parsed.data.username.toLowerCase(),
        parsed.data.email.toLowerCase(),
        parsed.data.full_name,
        hashPassword(parsed.data.password),
        ts,
        device.deviceId,
        ts,
        ts
      );

      writeAuditLog(db, {
        userId,
        userName: parsed.data.full_name,
        userRole: 'super_admin',
        deviceId: device.deviceId,
        action: 'INITIAL_SUPER_ADMIN_SETUP',
        module: 'Auth',
        recordId: userId,
        newValue: { username: parsed.data.username.toLowerCase(), email: parsed.data.email.toLowerCase() },
      });

      return { userId, fullName: parsed.data.full_name, username: parsed.data.username.toLowerCase(), email: parsed.data.email.toLowerCase(), createdAt: ts };
    });

    const session = createSession(result.userId);
    res.status(201).json({
      token: session.token,
      expiresAt: session.expiresAt,
      user: {
        id: result.userId,
        username: result.username,
        email: result.email,
        full_name: result.fullName,
        role: 'super_admin',
        status: 'active',
        department_id: null,
        permissions: [...ALL_PERMISSION_KEYS],
        device_id: session.deviceId,
        device_name: getLocalDeviceInfo().deviceName,
        last_login_at: result.createdAt,
        created_at: result.createdAt,
      },
    });
  } catch (err) {
    const e = err as Error & { status?: number };
    res.status(e.status || 500).json({ error: e.message || 'Bootstrap failed.' });
  }
});

adminRouter.post('/auth/login', (req, res) => {
  const schema = z.object({
    identifier: z.string().trim().min(1),
    password: z.string().min(1),
  });
  const parsed = schema.safeParse(req.body);
  if (!parsed.success) {
    return res.status(400).json({ error: 'Username/email and password are required.' });
  }

  const db = getDb();
  const ident = parsed.data.identifier.toLowerCase();
  const ip = getClientIp(req);
  const ipLimit = consumeRateLimit(`login-ip:${ip}`, 30, 15 * 60 * 1000);
  if (!ipLimit.allowed) {
    res.setHeader('Retry-After', String(ipLimit.retryAfterSec));
    return res.status(429).json({ error: `Too many sign-in attempts from this network. Try again in ${ipLimit.retryAfterSec}s.` });
  }
  const acctLimitKey = `login-acct:${ip}:${ident}`;
  const acctLimit = consumeRateLimit(acctLimitKey, 10, 15 * 60 * 1000);
  if (!acctLimit.allowed) {
    res.setHeader('Retry-After', String(acctLimit.retryAfterSec));
    return res.status(429).json({ error: `Too many failed attempts for this account. Try again in ${acctLimit.retryAfterSec}s.` });
  }

  const user = db
    .prepare(
      `SELECT u.*, d.name AS department_name
       FROM users u
       LEFT JOIN departments d ON d.id = u.department_id
       WHERE lower(u.username) = ? OR lower(u.email) = ?`
    )
    .get(ident, ident) as
    | {
        id: string;
        username: string;
        email: string;
        full_name: string;
        password_hash: string;
        role: RoleKey;
        status: 'active' | 'suspended';
        department_id: string | null;
        department_name: string | null;
        created_at: string;
      }
    | undefined;

  if (!user || !verifyPassword(parsed.data.password, user.password_hash)) {
    return res.status(401).json({ error: 'Invalid credentials.' });
  }
  if (user.status !== 'active') {
    return res.status(403).json({ error: 'This account is suspended. Contact your administrator.' });
  }

  clearRateLimit(acctLimitKey);

  try {
    const session = createSession(user.id);
    const ts = nowIso();
    db.prepare(`UPDATE users SET last_login_at = ? WHERE id = ?`).run(ts, user.id);
    writeAuditLog(db, {
      userId: user.id,
      userName: user.full_name,
      userRole: user.role,
      deviceId: session.deviceId,
      action: 'LOGIN',
      module: 'Auth',
      recordId: user.id,
    });
    res.json({
      token: session.token,
      expiresAt: session.expiresAt,
      user: {
        id: user.id,
        username: user.username,
        email: user.email,
        full_name: user.full_name,
        role: user.role,
        status: user.status,
        department_id: user.department_id,
        department_name: user.department_name,
        permissions: computeUserPermissions(user.id, user.role),
        device_id: session.deviceId,
        device_name: getLocalDeviceInfo().deviceName,
        last_login_at: ts,
        created_at: user.created_at,
      },
    });
  } catch (err) {
    res.status(403).json({ error: err instanceof Error ? err.message : 'Login failed.' });
  }
});

adminRouter.post('/auth/logout', authenticate, (req, res) => {
  const db = getDb();
  if (req.sessionTokenHash) {
    db.prepare(`DELETE FROM sessions WHERE token_hash = ?`).run(req.sessionTokenHash);
  }
  writeAuditLog(db, {
    userId: req.user!.id,
    userName: req.user!.full_name,
    userRole: req.user!.role,
    deviceId: req.user!.device_id,
    action: 'LOGOUT',
    module: 'Auth',
    recordId: req.user!.id,
  });
  res.json({ ok: true });
});

adminRouter.get('/auth/me', authenticate, (req, res) => {
  res.json({ user: req.user });
});

adminRouter.post('/auth/change-password', authenticate, (req, res) => {
  const schema = z.object({
    current_password: z.string().min(1),
    new_password: z.string().min(8).max(128),
  });
  const parsed = schema.safeParse(req.body);
  if (!parsed.success) {
    return res.status(400).json({ error: parsed.error.issues[0]?.message || 'Invalid password input.' });
  }
  const db = getDb();
  const row = db.prepare(`SELECT password_hash FROM users WHERE id = ?`).get(req.user!.id) as
    | { password_hash: string }
    | undefined;
  if (!row || !verifyPassword(parsed.data.current_password, row.password_hash)) {
    return res.status(400).json({ error: 'Current password is incorrect.' });
  }
  db.prepare(`UPDATE users SET password_hash = ?, updated_at = ? WHERE id = ?`).run(
    hashPassword(parsed.data.new_password),
    nowIso(),
    req.user!.id
  );
  writeAuditLog(db, {
    userId: req.user!.id,
    userName: req.user!.full_name,
    userRole: req.user!.role,
    deviceId: req.user!.device_id,
    action: 'PASSWORD_CHANGED',
    module: 'Auth',
    recordId: req.user!.id,
  });
  res.json({ ok: true });
});

// --- Company Settings ---
adminRouter.get('/settings', authenticate, (_req, res) => {
  const db = getDb();
  const settings = db.prepare(`SELECT * FROM company_settings WHERE id = 1`).get();
  res.json({ settings });
});

adminRouter.put('/settings', authenticate, requirePermission('settings.manage'), (req, res) => {
  const schema = z.object({
    company_name: z.string().trim().min(1).max(160).optional(),
    company_name_ar: z.string().trim().max(160).optional(),
    currency: z.string().trim().min(2).max(8).optional(),
    vat_number: z.string().trim().max(64).optional(),
    vat_rate: z.number().min(0).max(100).optional(),
    allow_negative_stock: z.boolean().optional(),
    require_payment_approval: z.boolean().optional(),
    require_stock_issue_approval: z.boolean().optional(),
    require_grn_approval: z.boolean().optional(),
    backup_frequency_hours: z.number().int().min(1).max(720).optional(),
    backup_directory: z.string().trim().max(300).optional(),
    auto_sync_enabled: z.boolean().optional(),
  });
  const parsed = schema.safeParse(req.body);
  if (!parsed.success) {
    return res.status(400).json({ error: parsed.error.issues[0]?.message || 'Invalid settings.' });
  }
  const d = parsed.data;
  const db = getDb();
  const prev = db.prepare(`SELECT * FROM company_settings WHERE id = 1`).get();
  const ts = nowIso();
  db.prepare(
    `UPDATE company_settings SET
      company_name = COALESCE(?, company_name),
      company_name_ar = COALESCE(?, company_name_ar),
      currency = COALESCE(?, currency),
      vat_number = COALESCE(?, vat_number),
      vat_rate = COALESCE(?, vat_rate),
      allow_negative_stock = COALESCE(?, allow_negative_stock),
      require_payment_approval = COALESCE(?, require_payment_approval),
      require_stock_issue_approval = COALESCE(?, require_stock_issue_approval),
      require_grn_approval = COALESCE(?, require_grn_approval),
      backup_frequency_hours = COALESCE(?, backup_frequency_hours),
      backup_directory = COALESCE(?, backup_directory),
      auto_sync_enabled = COALESCE(?, auto_sync_enabled),
      updated_at = ?
     WHERE id = 1`
  ).run(
    d.company_name ?? null,
    d.company_name_ar ?? null,
    d.currency ?? null,
    d.vat_number ?? null,
    d.vat_rate ?? null,
    d.allow_negative_stock !== undefined ? (d.allow_negative_stock ? 1 : 0) : null,
    d.require_payment_approval !== undefined ? (d.require_payment_approval ? 1 : 0) : null,
    d.require_stock_issue_approval !== undefined ? (d.require_stock_issue_approval ? 1 : 0) : null,
    d.require_grn_approval !== undefined ? (d.require_grn_approval ? 1 : 0) : null,
    d.backup_frequency_hours ?? null,
    d.backup_directory ?? null,
    d.auto_sync_enabled !== undefined ? (d.auto_sync_enabled ? 1 : 0) : null,
    ts
  );
  const next = db.prepare(`SELECT * FROM company_settings WHERE id = 1`).get();
  writeAuditLog(db, {
    userId: req.user!.id,
    userName: req.user!.full_name,
    userRole: req.user!.role,
    deviceId: req.user!.device_id,
    action: 'SETTINGS_UPDATED',
    module: 'Settings',
    recordId: '1',
    previousValue: prev,
    newValue: next,
  });
  enqueueSyncEvent(db, {
    entityType: 'company_settings',
    entityId: '1',
    operation: 'update',
    payload: next,
  });
  res.json({ settings: next });
});

// --- Roles & Permissions ---
adminRouter.get('/roles', authenticate, (_req, res) => {
  const db = getDb();
  const roles = db.prepare(`SELECT * FROM roles ORDER BY hierarchy_rank DESC`).all() as Array<{
    role_key: RoleKey;
    label_en: string;
    label_ar: string;
    hierarchy_rank: number;
  }>;
  const rolePerms = db.prepare(`SELECT role_key, permission_key FROM role_permissions`).all() as Array<{
    role_key: RoleKey;
    permission_key: string;
  }>;
  const permMap: Record<string, string[]> = {};
  for (const r of roles) permMap[r.role_key] = [];
  for (const rp of rolePerms) {
    permMap[rp.role_key]?.push(rp.permission_key);
  }
  res.json({
    roles: roles.map((r) => ({ ...r, permissions: permMap[r.role_key] || [] })),
    catalog: PERMISSIONS,
  });
});

adminRouter.put('/roles/:roleKey/permissions', authenticate, requirePermission('roles.manage'), (req, res) => {
  const roleParsed = roleKeySchema.safeParse(req.params.roleKey);
  if (!roleParsed.success) {
    return res.status(400).json({ error: 'Invalid role key.' });
  }
  const roleKey = roleParsed.data;
  if (roleKey === 'super_admin') {
    return res.status(403).json({ error: 'Super Admin permissions are unrestricted and cannot be reduced.' });
  }
  const schema = z.object({
    permissions: z.array(z.string()),
  });
  const parsed = schema.safeParse(req.body);
  if (!parsed.success) {
    return res.status(400).json({ error: 'Invalid permissions list.' });
  }
  const validSet = new Set(ALL_PERMISSION_KEYS);
  const filtered = [...new Set(parsed.data.permissions.filter((p) => validSet.has(p)))];

  withTransaction((db) => {
    const prev = db
      .prepare(`SELECT permission_key FROM role_permissions WHERE role_key = ?`)
      .all(roleKey) as Array<{ permission_key: string }>;
    db.prepare(`DELETE FROM role_permissions WHERE role_key = ?`).run(roleKey);
    const ins = db.prepare(`INSERT INTO role_permissions (role_key, permission_key) VALUES (?, ?)`);
    for (const p of filtered) {
      ins.run(roleKey, p);
    }
    writeAuditLog(db, {
      userId: req.user!.id,
      userName: req.user!.full_name,
      userRole: req.user!.role,
      deviceId: req.user!.device_id,
      action: 'ROLE_PERMISSIONS_UPDATED',
      module: 'Roles',
      recordId: roleKey,
      previousValue: prev.map((x) => x.permission_key),
      newValue: filtered,
    });
  });

  res.json({ ok: true, role_key: roleKey, permissions: filtered });
});

// --- Users ---
adminRouter.get('/users', authenticate, requirePermission('users.view'), (_req, res) => {
  const db = getDb();
  const rows = db
    .prepare(
      `SELECT u.id, u.username, u.email, u.full_name, u.role, u.status, u.department_id, u.last_login_at, u.created_at,
              d.name AS department_name
       FROM users u
       LEFT JOIN departments d ON d.id = u.department_id
       ORDER BY u.created_at ASC`
    )
    .all() as Array<{
    id: string;
    username: string;
    email: string;
    full_name: string;
    role: RoleKey;
    status: 'active' | 'suspended';
    department_id: string | null;
    department_name: string | null;
    last_login_at: string | null;
    created_at: string;
  }>;

  const overridesStmt = db.prepare(
    `SELECT permission_key, effect FROM user_permission_overrides WHERE user_id = ?`
  );
  const users = rows.map((u) => ({
    ...u,
    overrides: overridesStmt.all(u.id),
    effective_permissions: computeUserPermissions(u.id, u.role),
  }));
  res.json({ users });
});

adminRouter.post('/users', authenticate, requirePermission('users.create'), (req, res) => {
  const schema = z.object({
    username: z.string().trim().min(3).max(120).regex(/^[a-zA-Z0-9._@-]+$/),
    email: z.string().trim().email(),
    full_name: z.string().trim().min(2).max(120),
    password: z.string().min(8).max(128),
    role: roleKeySchema,
    department_id: z.string().nullable().optional(),
  });
  const parsed = schema.safeParse(req.body);
  if (!parsed.success) {
    return res.status(400).json({ error: parsed.error.issues[0]?.message || 'Invalid user data.' });
  }
  const actor = req.user!;
  if (!canManageRole(actor.role, parsed.data.role)) {
    return res.status(403).json({
      error: `Your role (${actor.role}) cannot create users with role ${parsed.data.role}.`,
    });
  }

  try {
    const id = newId();
    const ts = nowIso();
    withTransaction((db) => {
      db.prepare(
        `INSERT INTO users (id, username, email, full_name, password_hash, role, status, department_id, version, device_id, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, 'active', ?, 1, ?, ?, ?)`
      ).run(
        id,
        parsed.data.username.toLowerCase(),
        parsed.data.email.toLowerCase(),
        parsed.data.full_name,
        hashPassword(parsed.data.password),
        parsed.data.role,
        parsed.data.department_id || null,
        actor.device_id,
        ts,
        ts
      );
      writeAuditLog(db, {
        userId: actor.id,
        userName: actor.full_name,
        userRole: actor.role,
        deviceId: actor.device_id,
        action: 'USER_CREATED',
        module: 'Users',
        recordId: id,
        newValue: {
          username: parsed.data.username.toLowerCase(),
          email: parsed.data.email.toLowerCase(),
          full_name: parsed.data.full_name,
          role: parsed.data.role,
        },
      });
      enqueueSyncEvent(db, {
        entityType: 'users',
        entityId: id,
        operation: 'create',
        payload: { id, username: parsed.data.username.toLowerCase(), role: parsed.data.role },
      });
    });
    res.status(201).json({ id, ok: true });
  } catch (err) {
    const msg = err instanceof Error ? err.message : '';
    if (msg.includes('UNIQUE')) {
      return res.status(409).json({ error: 'Username or email already exists.' });
    }
    res.status(500).json({ error: 'Failed to create user.' });
  }
});

adminRouter.put('/users/:id', authenticate, requirePermission('users.edit'), (req, res) => {
  const schema = z.object({
    full_name: z.string().trim().min(2).max(120).optional(),
    email: z.string().trim().email().optional(),
    role: roleKeySchema.optional(),
    status: z.enum(['active', 'suspended']).optional(),
    department_id: z.string().nullable().optional(),
    new_password: z.string().min(8).max(128).optional(),
  });
  const parsed = schema.safeParse(req.body);
  if (!parsed.success) {
    return res.status(400).json({ error: parsed.error.issues[0]?.message || 'Invalid update data.' });
  }

  const db = getDb();
  const target = db
    .prepare(`SELECT id, username, email, full_name, role, status, department_id FROM users WHERE id = ?`)
    .get(req.params.id) as
    | {
        id: string;
        username: string;
        email: string;
        full_name: string;
        role: RoleKey;
        status: 'active' | 'suspended';
        department_id: string | null;
      }
    | undefined;
  if (!target) {
    return res.status(404).json({ error: 'User not found.' });
  }

  const actor = req.user!;
  // Super Admin protection: nobody except Super Admin may modify Super Admin
  if (target.role === 'super_admin' && actor.role !== 'super_admin') {
    return res.status(403).json({ error: 'Protected account: only a Super Admin can modify a Super Admin.' });
  }
  // Managers cannot elevate anyone (including themselves) to super_admin or equal rank
  if (parsed.data.role && !canManageRole(actor.role, parsed.data.role)) {
    return res.status(403).json({
      error: `Your role (${actor.role}) cannot assign role ${parsed.data.role}.`,
    });
  }
  if (actor.role !== 'super_admin' && ROLE_RANK[actor.role] <= ROLE_RANK[target.role] && target.id !== actor.id) {
    return res.status(403).json({ error: 'You cannot modify a user with equal or higher authority.' });
  }
  // Last active Super Admin guard
  if (target.role === 'super_admin') {
    const downgrading = parsed.data.role && parsed.data.role !== 'super_admin';
    const suspending = parsed.data.status === 'suspended';
    if ((downgrading || suspending) && countActiveSuperAdmins() <= 1) {
      return res.status(400).json({
        error: 'At least one active Super Admin must always exist.',
      });
    }
  }

  const ts = nowIso();
  withTransaction((tx) => {
    tx.prepare(
      `UPDATE users SET
        full_name = COALESCE(?, full_name),
        email = COALESCE(?, email),
        role = COALESCE(?, role),
        status = COALESCE(?, status),
        department_id = CASE WHEN ? THEN ? ELSE department_id END,
        password_hash = COALESCE(?, password_hash),
        version = version + 1,
        updated_at = ?
       WHERE id = ?`
    ).run(
      parsed.data.full_name ?? null,
      parsed.data.email ? parsed.data.email.toLowerCase() : null,
      parsed.data.role ?? null,
      parsed.data.status ?? null,
      parsed.data.department_id !== undefined ? 1 : 0,
      parsed.data.department_id ?? null,
      parsed.data.new_password ? hashPassword(parsed.data.new_password) : null,
      ts,
      target.id
    );
    if (parsed.data.status === 'suspended') {
      tx.prepare(`DELETE FROM sessions WHERE user_id = ?`).run(target.id);
    }
    writeAuditLog(tx, {
      userId: actor.id,
      userName: actor.full_name,
      userRole: actor.role,
      deviceId: actor.device_id,
      action: 'USER_UPDATED',
      module: 'Users',
      recordId: target.id,
      previousValue: target,
      newValue: { ...parsed.data, new_password: parsed.data.new_password ? '[REDACTED]' : undefined },
    });
  });

  res.json({ ok: true });
});

adminRouter.put('/users/:id/permissions', authenticate, requirePermission('roles.manage'), (req, res) => {
  const schema = z.object({
    overrides: z.array(
      z.object({
        permission_key: z.string(),
        effect: z.enum(['grant', 'revoke']),
      })
    ),
  });
  const parsed = schema.safeParse(req.body);
  if (!parsed.success) {
    return res.status(400).json({ error: 'Invalid overrides payload.' });
  }
  const db = getDb();
  const target = db.prepare(`SELECT id, role, full_name FROM users WHERE id = ?`).get(req.params.id) as
    | { id: string; role: RoleKey; full_name: string }
    | undefined;
  if (!target) {
    return res.status(404).json({ error: 'User not found.' });
  }
  if (target.role === 'super_admin') {
    return res.status(400).json({ error: 'Super Admin already holds unrestricted authority.' });
  }
  const validSet = new Set(ALL_PERMISSION_KEYS);
  const ts = nowIso();
  withTransaction((tx) => {
    const prev = tx
      .prepare(`SELECT permission_key, effect FROM user_permission_overrides WHERE user_id = ?`)
      .all(target.id);
    tx.prepare(`DELETE FROM user_permission_overrides WHERE user_id = ?`).run(target.id);
    const ins = tx.prepare(
      `INSERT INTO user_permission_overrides (user_id, permission_key, effect, updated_by, updated_at)
       VALUES (?, ?, ?, ?, ?)`
    );
    for (const ov of parsed.data.overrides) {
      if (validSet.has(ov.permission_key)) {
        ins.run(target.id, ov.permission_key, ov.effect, req.user!.id, ts);
      }
    }
    writeAuditLog(tx, {
      userId: req.user!.id,
      userName: req.user!.full_name,
      userRole: req.user!.role,
      deviceId: req.user!.device_id,
      action: 'USER_PERMISSIONS_OVERRIDDEN',
      module: 'Permissions',
      recordId: target.id,
      previousValue: prev,
      newValue: parsed.data.overrides,
    });
  });

  res.json({
    ok: true,
    effective_permissions: computeUserPermissions(target.id, target.role),
  });
});

adminRouter.delete('/users/:id', authenticate, requirePermission('users.remove'), (req, res) => {
  const db = getDb();
  const target = db
    .prepare(`SELECT id, username, role, status FROM users WHERE id = ?`)
    .get(req.params.id) as { id: string; username: string; role: RoleKey; status: string } | undefined;
  if (!target) {
    return res.status(404).json({ error: 'User not found.' });
  }
  const actor = req.user!;
  if (target.id === actor.id) {
    return res.status(400).json({ error: 'You cannot delete your own active account.' });
  }
  if (target.role === 'super_admin') {
    if (actor.role !== 'super_admin') {
      return res.status(403).json({ error: 'Managers cannot remove or disable a Super Admin.' });
    }
    if (countActiveSuperAdmins() <= 1) {
      return res.status(400).json({ error: 'Cannot remove the last active Super Admin.' });
    }
  }
  if (actor.role !== 'super_admin' && ROLE_RANK[actor.role] <= ROLE_RANK[target.role]) {
    return res.status(403).json({ error: 'You cannot remove a user with equal or higher role.' });
  }

  // Soft-remove (suspend + invalidate sessions) to preserve audit & historical transaction FK integrity
  withTransaction((tx) => {
    const hasHistory =
      (tx.prepare(`SELECT COUNT(*) AS cnt FROM purchase_orders WHERE created_by = ?`).get(target.id) as { cnt: number }).cnt +
      (tx.prepare(`SELECT COUNT(*) AS cnt FROM goods_receipts WHERE received_by = ?`).get(target.id) as { cnt: number }).cnt +
      (tx.prepare(`SELECT COUNT(*) AS cnt FROM payments WHERE recorded_by = ?`).get(target.id) as { cnt: number }).cnt;

    tx.prepare(`DELETE FROM sessions WHERE user_id = ?`).run(target.id);
    if (hasHistory === 0) {
      tx.prepare(`DELETE FROM users WHERE id = ?`).run(target.id);
    } else {
      tx.prepare(`UPDATE users SET status = 'suspended', updated_at = ? WHERE id = ?`).run(
        nowIso(),
        target.id
      );
    }
    writeAuditLog(tx, {
      userId: actor.id,
      userName: actor.full_name,
      userRole: actor.role,
      deviceId: actor.device_id,
      action: hasHistory === 0 ? 'USER_DELETED' : 'USER_SUSPENDED_RETAINED_FOR_AUDIT',
      module: 'Users',
      recordId: target.id,
      previousValue: target,
    });
  });

  res.json({ ok: true });
});

// --- Organization: Departments, Projects, Employees, Stores ---
adminRouter.get('/org/departments', authenticate, requirePermission('org.view'), (_req, res) => {
  const db = getDb();
  res.json({
    departments: db.prepare(`SELECT * FROM departments ORDER BY code ASC`).all(),
  });
});

adminRouter.post('/org/departments', authenticate, requirePermission('org.manage'), (req, res) => {
  const schema = z.object({
    name: z.string().trim().min(2).max(120),
    name_ar: z.string().trim().max(120).optional().default(''),
    manager_name: z.string().trim().max(120).optional().default(''),
  });
  const parsed = schema.safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ error: parsed.error.issues[0]?.message });
  const id = newId();
  const ts = nowIso();
  const db = getDb();
  const code = nextSequenceNumber(db, 'DEPT', 'departments', 'code');
  db.prepare(
    `INSERT INTO departments (id, code, name, name_ar, manager_name, device_id, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?)`
  ).run(id, code, parsed.data.name, parsed.data.name_ar, parsed.data.manager_name, req.user!.device_id, ts, ts);
  writeAuditLog(db, {
    userId: req.user!.id,
    userName: req.user!.full_name,
    userRole: req.user!.role,
    deviceId: req.user!.device_id,
    action: 'DEPARTMENT_CREATED',
    module: 'Organization',
    recordId: id,
    newValue: { code, ...parsed.data },
  });
  res.status(201).json({ id, code });
});

adminRouter.get('/org/projects', authenticate, requirePermission('org.view'), (_req, res) => {
  const db = getDb();
  res.json({
    projects: db
      .prepare(
        `SELECT p.*, d.name AS department_name
         FROM projects p
         LEFT JOIN departments d ON d.id = p.department_id
         ORDER BY p.code ASC`
      )
      .all(),
  });
});

adminRouter.post('/org/projects', authenticate, requirePermission('org.manage'), (req, res) => {
  const schema = z.object({
    name: z.string().trim().min(2).max(140),
    name_ar: z.string().trim().max(140).optional().default(''),
    department_id: z.string().nullable().optional(),
    status: z.enum(['active', 'completed', 'on_hold']).optional().default('active'),
  });
  const parsed = schema.safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ error: parsed.error.issues[0]?.message });
  const id = newId();
  const ts = nowIso();
  const db = getDb();
  const code = nextSequenceNumber(db, 'PRJ', 'projects', 'code');
  db.prepare(
    `INSERT INTO projects (id, code, name, name_ar, department_id, status, device_id, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`
  ).run(id, code, parsed.data.name, parsed.data.name_ar, parsed.data.department_id || null, parsed.data.status, req.user!.device_id, ts, ts);
  writeAuditLog(db, {
    userId: req.user!.id,
    userName: req.user!.full_name,
    userRole: req.user!.role,
    deviceId: req.user!.device_id,
    action: 'PROJECT_CREATED',
    module: 'Organization',
    recordId: id,
    newValue: { code, ...parsed.data },
  });
  res.status(201).json({ id, code });
});

adminRouter.get('/org/employees', authenticate, requirePermission('org.view'), (_req, res) => {
  const db = getDb();
  res.json({
    employees: db
      .prepare(
        `SELECT e.*, d.name AS department_name, p.name AS project_name
         FROM employees e
         LEFT JOIN departments d ON d.id = e.department_id
         LEFT JOIN projects p ON p.id = e.project_id
         ORDER BY e.employee_code ASC`
      )
      .all(),
  });
});

adminRouter.post('/org/employees', authenticate, requirePermission('org.manage'), (req, res) => {
  const schema = z.object({
    full_name: z.string().trim().min(2).max(120),
    email: z.string().trim().max(120).optional().default(''),
    phone: z.string().trim().max(40).optional().default(''),
    job_title: z.string().trim().max(120).optional().default(''),
    department_id: z.string().nullable().optional(),
    project_id: z.string().nullable().optional(),
  });
  const parsed = schema.safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ error: parsed.error.issues[0]?.message });
  const id = newId();
  const ts = nowIso();
  const db = getDb();
  const code = nextSequenceNumber(db, 'EMP', 'employees', 'employee_code');
  db.prepare(
    `INSERT INTO employees (id, employee_code, full_name, email, phone, job_title, department_id, project_id, status, device_id, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'active', ?, ?, ?)`
  ).run(
    id,
    code,
    parsed.data.full_name,
    parsed.data.email,
    parsed.data.phone,
    parsed.data.job_title,
    parsed.data.department_id || null,
    parsed.data.project_id || null,
    req.user!.device_id,
    ts,
    ts
  );
  writeAuditLog(db, {
    userId: req.user!.id,
    userName: req.user!.full_name,
    userRole: req.user!.role,
    deviceId: req.user!.device_id,
    action: 'EMPLOYEE_CREATED',
    module: 'Organization',
    recordId: id,
    newValue: { employee_code: code, ...parsed.data },
  });
  res.status(201).json({ id, employee_code: code });
});

adminRouter.get('/org/stores', authenticate, (_req, res) => {
  const db = getDb();
  res.json({ stores: db.prepare(`SELECT * FROM stores ORDER BY is_main DESC, code ASC`).all() });
});

adminRouter.post('/org/stores', authenticate, requirePermission('settings.manage'), (req, res) => {
  const schema = z.object({
    code: z.string().trim().min(2).max(20).regex(/^[a-zA-Z0-9_-]+$/),
    name: z.string().trim().min(2).max(120),
    name_ar: z.string().trim().max(120).optional().default(''),
    location: z.string().trim().max(160).optional().default(''),
  });
  const parsed = schema.safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ error: parsed.error.issues[0]?.message });
  const id = newId();
  const ts = nowIso();
  const db = getDb();
  db.prepare(
    `INSERT INTO stores (id, code, name, name_ar, location, is_main, status, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, 0, 'active', ?, ?)`
  ).run(id, parsed.data.code.toUpperCase(), parsed.data.name, parsed.data.name_ar, parsed.data.location, ts, ts);
  res.status(201).json({ id });
});

// --- Devices ---
adminRouter.get('/devices', authenticate, requirePermission('devices.manage'), (_req, res) => {
  const db = getDb();
  const rows = db
    .prepare(
      `SELECT d.*, u.full_name AS registered_by_name,
              (SELECT COUNT(*) FROM sync_queue sq WHERE sq.device_id = d.device_id AND sq.status IN ('pending','conflict','failed')) AS pending_uploads
       FROM devices d
       LEFT JOIN users u ON u.id = d.registered_by
       ORDER BY d.last_seen_at DESC`
    )
    .all();
  res.json({ devices: rows });
});

adminRouter.post('/devices/register-current', authenticate, (req, res) => {
  const device = ensureCurrentDeviceRegistered(req.user!.id);
  res.json({ device });
});

adminRouter.post('/devices/:id/revoke', authenticate, requirePermission('devices.manage'), (req, res) => {
  const db = getDb();
  const dev = db.prepare(`SELECT * FROM devices WHERE id = ?`).get(req.params.id) as
    | { id: string; device_id: string; device_name: string }
    | undefined;
  if (!dev) return res.status(404).json({ error: 'Device not found.' });
  const pendingRow = db
    .prepare(`SELECT COUNT(*) AS cnt FROM sync_queue WHERE device_id = ? AND status IN ('pending','conflict','failed')`)
    .get(dev.device_id) as { cnt: number };

  withTransaction((tx) => {
    tx.prepare(`UPDATE devices SET status = 'revoked', revoked_at = ? WHERE id = ?`).run(
      nowIso(),
      dev.id
    );
    tx.prepare(`DELETE FROM sessions WHERE device_id = ?`).run(dev.device_id);
    writeAuditLog(tx, {
      userId: req.user!.id,
      userName: req.user!.full_name,
      userRole: req.user!.role,
      deviceId: req.user!.device_id,
      action: 'DEVICE_REVOKED',
      module: 'Devices',
      recordId: dev.device_id,
      newValue: { revoked: true, pending_unsynced_warning: pendingRow.cnt },
    });
  });

  res.json({ ok: true, pending_unsynced_count: pendingRow.cnt });
});

adminRouter.post('/devices/:id/reactivate', authenticate, requirePermission('devices.manage'), (req, res) => {
  const db = getDb();
  db.prepare(`UPDATE devices SET status = 'active', revoked_at = NULL WHERE id = ?`).run(req.params.id);
  writeAuditLog(db, {
    userId: req.user!.id,
    userName: req.user!.full_name,
    userRole: req.user!.role,
    deviceId: req.user!.device_id,
    action: 'DEVICE_REACTIVATED',
    module: 'Devices',
    recordId: req.params.id,
  });
  res.json({ ok: true });
});

// --- Sync ---
adminRouter.get('/sync/status', authenticate, (_req, res) => {
  res.json({ status: getSyncStatus() });
});

adminRouter.get('/sync/queue', authenticate, requirePermission('sync.manage'), (_req, res) => {
  const db = getDb();
  const items = db.prepare(`SELECT * FROM sync_queue ORDER BY created_at DESC LIMIT 200`).all();
  res.json({ items });
});

adminRouter.post('/sync/mode', authenticate, requirePermission('sync.manage'), (req, res) => {
  const schema = z.object({ online: z.boolean() });
  const parsed = schema.safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ error: 'Invalid mode.' });
  const db = getDb();
  db.prepare(`UPDATE sync_state SET online_mode = ?, updated_at = ? WHERE id = 1`).run(
    parsed.data.online ? 1 : 0,
    nowIso()
  );
  res.json({ status: getSyncStatus() });
});

adminRouter.post('/sync/run', authenticate, requirePermission('sync.manage'), async (req, res) => {
  const result = await runIncrementalSync(req.user!);
  res.json({ ...result, status: getSyncStatus() });
});

adminRouter.get('/sync/full-snapshot', authenticate, (_req, res) => {
  res.json(buildFullDatasetSnapshot());
});

adminRouter.post('/sync/queue/:id/resolve', authenticate, requirePermission('sync.manage'), (req, res) => {
  const schema = z.object({ resolution: z.enum(['keep_local', 'accept_cloud', 'retry']) });
  const parsed = schema.safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ error: 'Invalid resolution.' });
  const db = getDb();
  const status = parsed.data.resolution === 'retry' ? 'pending' : 'synced';
  db.prepare(`UPDATE sync_queue SET status = ?, error_message = NULL, synced_at = ? WHERE id = ?`).run(
    status,
    status === 'synced' ? nowIso() : null,
    req.params.id
  );
  writeAuditLog(db, {
    userId: req.user!.id,
    userName: req.user!.full_name,
    userRole: req.user!.role,
    deviceId: req.user!.device_id,
    action: 'SYNC_CONFLICT_RESOLVED',
    module: 'Sync',
    recordId: req.params.id,
    newValue: parsed.data,
  });
  res.json({ ok: true, status: getSyncStatus() });
});

// --- Backups ---
adminRouter.get('/backups', authenticate, requirePermission('backup.manage'), (_req, res) => {
  const db = getDb();
  const backups = db.prepare(`SELECT * FROM backups ORDER BY created_at DESC`).all();
  const pendingRow = db
    .prepare(`SELECT COUNT(*) AS cnt FROM sync_queue WHERE status IN ('pending','conflict','failed')`)
    .get() as { cnt: number };
  res.json({ backups, pending_unsynced_count: pendingRow.cnt });
});

adminRouter.post('/backups/create', authenticate, requirePermission('backup.manage'), (req, res) => {
  const notes = typeof req.body?.notes === 'string' ? req.body.notes.slice(0, 300) : '';
  try {
    const backup = backupDatabase('manual', req.user!.full_name, notes);
    const db = getDb();
    writeAuditLog(db, {
      userId: req.user!.id,
      userName: req.user!.full_name,
      userRole: req.user!.role,
      deviceId: req.user!.device_id,
      action: 'BACKUP_CREATED',
      module: 'Backup',
      recordId: backup.id,
      newValue: { filename: backup.filename, size_bytes: backup.size_bytes },
    });
    res.status(201).json({ backup });
  } catch (err) {
    res.status(500).json({ error: err instanceof Error ? err.message : 'Backup failed.' });
  }
});

adminRouter.get('/backups/:filename/download', authenticate, requirePermission('backup.manage'), (req, res) => {
  const resolved = resolveSafeSubpath(BACKUPS_DIR, req.params.filename);
  if (!resolved || !fs.existsSync(resolved)) {
    return res.status(404).json({ error: 'Backup file not found.' });
  }
  res.download(resolved, path.basename(resolved));
});

adminRouter.post('/backups/restore', authenticate, requirePermission('backup.manage'), (req, res) => {
  const schema = z.object({ filename: z.string().min(1) });
  const parsed = schema.safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ error: 'Filename is required.' });
  try {
    restoreDatabaseFromFile(parsed.data.filename, req.user!.full_name);
    const db = getDb();
    writeAuditLog(db, {
      userId: req.user!.id,
      userName: req.user!.full_name,
      userRole: req.user!.role,
      deviceId: req.user!.device_id,
      action: 'BACKUP_RESTORED',
      module: 'Backup',
      recordId: parsed.data.filename,
    });
    res.json({ ok: true, message: 'Database restored successfully. Please sign in again if sessions changed.' });
  } catch (err) {
    res.status(400).json({ error: err instanceof Error ? err.message : 'Restore failed.' });
  }
});

// --- Automatic Cloud Snapshot Persistence Status & Manual Push ---
adminRouter.get('/backups/cloud-snapshot/status', authenticate, requirePermission('backup.manage'), (_req, res) => {
  res.json(getCloudSnapshotStatus());
});

adminRouter.post('/backups/cloud-snapshot/push', authenticate, requirePermission('backup.manage'), async (_req, res) => {
  const result = await pushSnapshotToCloud();
  if (!result.ok) {
    return res.status(400).json({ ok: false, error: result.message, status: getCloudSnapshotStatus() });
  }
  res.json({ ok: true, message: result.message, status: getCloudSnapshotStatus() });
});

adminRouter.get('/backups/health', authenticate, requirePermission('backup.manage'), (_req, res) => {
  try {
    const health = runDatabaseIntegrityCheck();
    res.json(health);
  } catch (err) {
    res.status(500).json({ ok: false, error: err instanceof Error ? err.message : 'Integrity check failed.' });
  }
});

adminRouter.get('/backups/cloud-history', authenticate, requirePermission('backup.manage'), async (_req, res) => {
  try {
    const items = await listCloudHistory();
    res.json({ items });
  } catch (err) {
    res.status(500).json({ error: err instanceof Error ? err.message : 'Failed to load cloud history.' });
  }
});

adminRouter.post('/backups/cloud-history/restore', authenticate, async (req, res) => {
  if (req.user?.role !== 'super_admin') {
    return res.status(403).json({ error: 'Only Super Admin can restore from daily cloud history.' });
  }
  const ip = getClientIp(req);
  const rl = consumeRateLimit(`cloud-history-restore:${ip}`, 5, 15 * 60 * 1000);
  if (!rl.allowed) {
    res.setHeader('Retry-After', String(rl.retryAfterSec));
    return res.status(429).json({ error: `Too many restore attempts. Try again in ${rl.retryAfterSec}s.` });
  }

  const schema = z.object({
    filename: z.string().regex(/^ean_event_\d{4}-\d{2}-\d{2}\.sqlite$/, 'Invalid snapshot filename.'),
  });
  const parsed = schema.safeParse(req.body);
  if (!parsed.success) {
    return res.status(400).json({ error: 'Invalid cloud history snapshot filename.' });
  }

  try {
    const result = await restoreFromCloudHistory(parsed.data.filename, req.user.full_name);
    const restoredDb = getDb();
    writeAuditLog(restoredDb, {
      userId: req.user.id,
      userName: req.user.full_name,
      userRole: req.user.role,
      deviceId: req.user.device_id,
      action: 'CLOUD_HISTORY_RESTORED',
      module: 'Backup',
      recordId: parsed.data.filename,
      newValue: { restored_users: result.restored_users },
    });
    emitUiEvent('ledger:updated', {
      tx_id: 'cloud-history-restore',
      entity_type: 'system',
      operation: 'restore',
      remote: false,
      at: nowIso(),
    });
    res.json(result);
  } catch (err) {
    res.status(400).json({ error: err instanceof Error ? err.message : 'Cloud history restore failed.' });
  }
});

// --- Upload & Restore Full Backup (.zip or .sqlite) ---
// Allowed either when authenticated with backup.manage, OR once during fresh setup when zero users exist.
adminRouter.post('/backups/upload-restore', async (req, res) => {
  const ip = getClientIp(req);
  const rl = consumeRateLimit(`upload-restore:${ip}`, 5, 15 * 60 * 1000);
  if (!rl.allowed) {
    res.setHeader('Retry-After', String(rl.retryAfterSec));
    return res.status(429).json({ error: `Too many restore attempts. Try again in ${rl.retryAfterSec}s.` });
  }

  const db = getDb();
  const userCount = (db.prepare(`SELECT COUNT(*) AS cnt FROM users`).get() as { cnt: number }).cnt;
  const isFreshSetup = userCount === 0;

  let actorName = 'First-Time Restore';
  if (!isFreshSetup) {
    // Enforce authentication + backup.manage permission when live users already exist
    await new Promise<void>((resolve, reject) => {
      const done = () => {
        res.off('finish', done);
        res.off('close', done);
        resolve();
      };
      res.once('finish', done);
      res.once('close', done);
      authenticate(req, res, (err?: unknown) => {
        res.off('finish', done);
        res.off('close', done);
        if (err) reject(err);
        else resolve();
      });
    });
    if (res.headersSent) return;
    if (!req.user || (req.user.role !== 'super_admin' && !req.user.permissions.includes('backup.manage'))) {
      return res.status(403).json({ error: 'Only Super Admin or backup managers can restore backups.' });
    }
    actorName = req.user.full_name;
  } else {
    const passcode = typeof req.body?.bootstrap_passcode === 'string' ? req.body.bootstrap_passcode : undefined;
    if (!verifyBootstrapPasscode(passcode)) {
      return res.status(403).json({ error: 'Invalid bootstrap passcode.' });
    }
  }

  const schema = z.object({
    filename: z.string().trim().min(1).max(200),
    content_base64: z.string().min(64).max(32_000_000),
    bootstrap_passcode: z.string().optional(),
  });
  const parsed = schema.safeParse(req.body);
  if (!parsed.success) {
    return res.status(400).json({ error: 'Please select a valid .zip or .sqlite backup file (max 22 MB).' });
  }

  let tmpSqlite: string | null = null;
  try {
    const lowerName = parsed.data.filename.toLowerCase();
    const rawBuf = Buffer.from(parsed.data.content_base64, 'base64');
    let sqliteBuf: Buffer | null = null;
    const restoredUploads: Array<{ name: string; data: Buffer }> = [];

    if (lowerName.endsWith('.zip')) {
      const zip = await JSZip.loadAsync(rawBuf);
      const dbEntry =
        zip.file('ean_event_database.sqlite') ||
        zip.file('mizan_erp_database.sqlite') ||
        Object.values(zip.files).find((f) => !f.dir && f.name.toLowerCase().endsWith('.sqlite'));
      if (!dbEntry) {
        return res.status(400).json({ error: 'No .sqlite database file was found inside the uploaded .zip archive.' });
      }
      sqliteBuf = await dbEntry.async('nodebuffer');

      // Safely gather valid attachment uploads (strict filename regex prevents zip-slip)
      for (const [entryPath, entry] of Object.entries(zip.files)) {
        if (entry.dir) continue;
        if (!entryPath.startsWith('uploads/')) continue;
        const safeName = path.basename(entryPath);
        if (!/^[a-f0-9]{24}\.(png|jpg|webp|pdf)$/.test(safeName)) continue;
        restoredUploads.push({ name: safeName, data: await entry.async('nodebuffer') });
      }
    } else if (lowerName.endsWith('.sqlite') || lowerName.endsWith('.db')) {
      sqliteBuf = rawBuf;
    } else {
      return res.status(400).json({ error: 'Only .zip (Complete Data Archive) or .sqlite backup files are supported.' });
    }

    if (!sqliteBuf || !isValidSqliteBuffer(sqliteBuf)) {
      return res.status(400).json({ error: 'The uploaded file is not a valid SQLite database backup.' });
    }

    // Write to temp file and verify schema before swapping live DB
    tmpSqlite = path.join(os.tmpdir(), `ean_upload_restore_${Date.now()}.sqlite`);
    fs.writeFileSync(tmpSqlite, sqliteBuf);

    let restoredUserCount = 0;
    let testDb: DatabaseSync | null = null;
    try {
      testDb = new DatabaseSync(tmpSqlite, { readOnly: true });
      const tbl = testDb
        .prepare(`SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'users'`)
        .get() as { name: string } | undefined;
      if (!tbl) {
        return res.status(400).json({ error: 'This SQLite file does not contain EAN Event user/ERP tables.' });
      }
      restoredUserCount = (testDb.prepare(`SELECT COUNT(*) AS cnt FROM users`).get() as { cnt: number }).cnt;
    } finally {
      testDb?.close();
    }

    if (!isFreshSetup) {
      backupDatabase('pre_restore', actorName, `Auto safety backup before uploading ${path.basename(parsed.data.filename)}`);
    }

    closeDb();
    for (const suffix of ['-wal', '-shm']) {
      const side = DB_PATH + suffix;
      if (fs.existsSync(side)) fs.unlinkSync(side);
    }
    fs.mkdirSync(path.dirname(DB_PATH), { recursive: true });
    fs.copyFileSync(tmpSqlite, DB_PATH);

    // Restore attachments safely
    if (restoredUploads.length > 0) {
      fs.mkdirSync(UPLOADS_DIR, { recursive: true });
      for (const up of restoredUploads) {
        const dest = resolveSafeSubpath(UPLOADS_DIR, up.name);
        if (dest) fs.writeFileSync(dest, up.data);
      }
    }

    // Re-open live DB & automatically run non-destructive schema migrations for any new features
    const restoredDb = getDb();
    if (!isFreshSetup && req.user) {
      writeAuditLog(restoredDb, {
        userId: req.user.id,
        userName: actorName,
        userRole: req.user.role,
        deviceId: req.user.device_id,
        action: 'BACKUP_UPLOAD_RESTORED',
        module: 'Backup',
        recordId: path.basename(parsed.data.filename),
        newValue: { restored_users: restoredUserCount, restored_uploads: restoredUploads.length },
      });
    }

    emitUiEvent('ledger:updated', {
      tx_id: 'upload-restore',
      entity_type: 'system',
      operation: 'restore',
      remote: false,
      at: nowIso(),
    });

    res.json({
      ok: true,
      restored_users: restoredUserCount,
      restored_uploads: restoredUploads.length,
      message: `Backup restored cleanly (${restoredUserCount} user(s) and ${restoredUploads.length} attachment(s)). Please sign in with your previous Admin account.`,
    });
  } catch (err) {
    res.status(400).json({ error: err instanceof Error ? err.message : 'Backup upload restore failed.' });
  } finally {
    if (tmpSqlite && fs.existsSync(tmpSqlite)) {
      try {
        fs.unlinkSync(tmpSqlite);
      } catch {
        // ignore temp cleanup failure
      }
    }
  }
});

// Short-lived tokens proving the Super Admin downloaded a complete archive before wiping data
const EXPORT_TOKEN_TTL_MS = 30 * 60 * 1000;
const recentCompleteExports = new Map<string, { userId: string; expiresAt: number; filename: string }>();

function pruneExportTokens() {
  const now = Date.now();
  for (const [token, entry] of recentCompleteExports.entries()) {
    if (entry.expiresAt <= now) recentCompleteExports.delete(token);
  }
}

// --- Complete Company Data Archive (.zip: JSON + Multi-Sheet Excel + Atomic SQLite DB + Uploads) ---
adminRouter.get('/backups/export-complete-archive', authenticate, requirePermission('backup.manage'), async (req, res) => {
  try {
    pruneExportTokens();
    const db = getDb();
    const stamp = new Date().toISOString().slice(0, 10);
    const zip = new JSZip();

    // 1. Safe structured JSON export (no password hashes or session tokens)
    const snapshot = buildFullDatasetSnapshot();
    const usersSafe = db
      .prepare(`SELECT id, username, email, full_name, role, status, department_id, last_login_at, created_at, updated_at FROM users ORDER BY created_at ASC`)
      .all();
    const auditLogs = db
      .prepare(`SELECT * FROM audit_logs ORDER BY created_at DESC LIMIT 5000`)
      .all();
    const fullJson = {
      ...snapshot,
      users: usersSafe,
      audit_logs: auditLogs,
    };
    zip.file('company_data_complete.json', JSON.stringify(fullJson, null, 2));

    // 2. Multi-sheet Excel workbook (.xlsx) for immediate review in Microsoft Excel
    const wb = XLSX.utils.book_new();
    const excelSheets: Array<[string, unknown[]]> = [
      ['Products', snapshot.products as unknown[]],
      ['Categories', snapshot.product_categories as unknown[]],
      ['Suppliers', snapshot.suppliers as unknown[]],
      ['Purchase_Orders', snapshot.purchase_orders as unknown[]],
      ['PO_Items', snapshot.purchase_order_items as unknown[]],
      ['Goods_Receipts', snapshot.goods_receipts as unknown[]],
      ['GRN_Items', snapshot.goods_receipt_items as unknown[]],
      ['Payments', snapshot.payments as unknown[]],
      ['Inventory', snapshot.inventory_balances as unknown[]],
      ['Stock_Ledger', snapshot.inventory_ledger as unknown[]],
      ['Stock_Requests', snapshot.stock_requests as unknown[]],
      ['Departments', snapshot.departments as unknown[]],
      ['Projects', snapshot.projects as unknown[]],
      ['Employees', snapshot.employees as unknown[]],
      ['Stores', snapshot.stores as unknown[]],
      ['Users', usersSafe as unknown[]],
      ['Audit_Logs', auditLogs as unknown[]],
    ];
    for (const [sheetName, rows] of excelSheets) {
      const ws = XLSX.utils.json_to_sheet(rows.length > 0 ? (rows as Record<string, unknown>[]) : [{ info: 'No records' }]);
      XLSX.utils.book_append_sheet(wb, ws, sheetName.slice(0, 31));
    }
    const xlsxBuf = XLSX.write(wb, { type: 'buffer', bookType: 'xlsx' }) as Buffer;
    zip.file(`EAN-Event-All-Records-${stamp}.xlsx`, xlsxBuf);

    // 3. Atomic SQLite database snapshot for full restore later
    const safetySnap = backupDatabase('manual', req.user!.full_name, `Complete archive export (${stamp})`);
    const snapPath = resolveSafeSubpath(BACKUPS_DIR, safetySnap.filename);
    if (snapPath && fs.existsSync(snapPath)) {
      zip.file('ean_event_database.sqlite', fs.readFileSync(snapPath));
    }

    // 4. Uploaded invoices & attachments
    let uploadCount = 0;
    if (fs.existsSync(UPLOADS_DIR)) {
      const baseDir = path.resolve(UPLOADS_DIR);
      for (const entry of fs.readdirSync(baseDir)) {
        const target = path.resolve(baseDir, path.basename(entry));
        if (target.startsWith(baseDir + path.sep) && fs.statSync(target).isFile()) {
          zip.file(`uploads/${path.basename(entry)}`, fs.readFileSync(target));
          uploadCount += 1;
        }
      }
    }

    // 5. Short README
    zip.file(
      'README.txt',
      [
        'EAN Event — Complete Company Data Archive',
        `Exported on: ${new Date().toISOString()}`,
        `Exported by: ${req.user!.full_name} (${req.user!.role})`,
        '',
        'Included files:',
        '1. company_data_complete.json — Complete structured backup (password hashes excluded).',
        `2. EAN-Event-All-Records-${stamp}.xlsx — All ERP tables in separate Excel worksheets.`,
        '3. ean_event_database.sqlite — Full SQLite snapshot for restoration.',
        `4. uploads/ — ${uploadCount} uploaded invoice/attachment file(s).`,
        '',
        'To start fresh in EAN Event:',
        'Download this archive first, then use Fresh Start (Super Admin password + RESET).',
      ].join('\r\n')
    );

    const buffer = await zip.generateAsync({
      type: 'nodebuffer',
      compression: 'DEFLATE',
      compressionOptions: { level: 6 },
    });

    const exportToken = crypto.randomBytes(24).toString('hex');
    recentCompleteExports.set(exportToken, {
      userId: req.user!.id,
      expiresAt: Date.now() + EXPORT_TOKEN_TTL_MS,
      filename: safetySnap.filename,
    });

    writeAuditLog(db, {
      userId: req.user!.id,
      userName: req.user!.full_name,
      userRole: req.user!.role,
      deviceId: req.user!.device_id,
      action: 'COMPLETE_DATA_ARCHIVE_EXPORTED',
      module: 'Backup',
      recordId: safetySnap.filename,
    });

    res.setHeader('Content-Type', 'application/zip');
    res.setHeader('X-Export-Token', exportToken);
    res.setHeader('Access-Control-Expose-Headers', 'X-Export-Token, Content-Disposition');
    res.setHeader('Content-Disposition', `attachment; filename="EAN-Event-Complete-Data-${stamp}.zip"`);
    res.send(buffer);
  } catch (err) {
    res.status(500).json({ error: err instanceof Error ? err.message : 'Archive export failed.' });
  }
});

// --- Fresh Start / Complete Data Wipe (Super Admin Only + Mandatory Archive Export + Password Verification) ---
adminRouter.post('/system/fresh-start', authenticate, (req, res) => {
  pruneExportTokens();
  if (req.user!.role !== 'super_admin') {
    return res.status(403).json({ error: 'Only Super Admin can reset company data for a fresh start.' });
  }
  const rl = consumeRateLimit(`fresh-start:${req.user!.id}:${getClientIp(req)}`, 5, 15 * 60 * 1000);
  if (!rl.allowed) {
    res.setHeader('Retry-After', String(rl.retryAfterSec));
    return res.status(429).json({ error: `Too many reset attempts. Try again in ${rl.retryAfterSec}s.` });
  }
  const schema = z.object({
    password: z.string().min(1),
    confirmation: z.literal('RESET'),
    export_token: z.string().min(16),
    remove_other_users: z.boolean().optional(),
    wipe_super_admin: z.boolean().optional(),
    reset_company_settings: z.boolean().optional(),
  });
  const parsed = schema.safeParse(req.body);
  if (!parsed.success) {
    return res.status(400).json({
      error: 'Please download the complete data archive (.zip) first, enter your Super Admin password, and type RESET exactly.',
    });
  }

  const exportEntry = recentCompleteExports.get(parsed.data.export_token);
  if (!exportEntry || exportEntry.userId !== req.user!.id || exportEntry.expiresAt <= Date.now()) {
    return res.status(400).json({
      error: 'Mandatory backup required: Please download the complete company data archive (.zip) before wiping all data.',
    });
  }

  const db = getDb();
  const actorRow = db
    .prepare(`SELECT id, password_hash, full_name, role FROM users WHERE id = ?`)
    .get(req.user!.id) as { id: string; password_hash: string; full_name: string; role: string } | undefined;

  if (!actorRow || !verifyPassword(parsed.data.password, actorRow.password_hash)) {
    return res.status(401).json({ error: 'Incorrect Super Admin password.' });
  }

  try {
    // Consume the single-use export token only after password checks out
    recentCompleteExports.delete(parsed.data.export_token);

    // 1. Always create an automatic pre-reset SQLite safety backup first
    const safetyBackup = backupDatabase(
      'pre_restore',
      actorRow.full_name,
      parsed.data.wipe_super_admin
        ? 'Automatic full safety snapshot before Complete Wipe (including Super Admin)'
        : 'Automatic full safety snapshot before Fresh Start reset'
    );

    const wipeAllUsers = Boolean(parsed.data.wipe_super_admin);
    const ts = nowIso();
    withTransaction((tx) => {
      // Clear operational records in FK-safe child-to-parent order
      const clearTables = [
        'stock_request_items',
        'stock_requests',
        'inventory_ledger',
        'inventory_balances',
        'goods_receipt_items',
        'goods_receipts',
        'payments',
        'purchase_order_items',
        'purchase_orders',
        'products',
        'product_categories',
        'suppliers',
        'employees',
        'projects',
        'departments',
        'notifications',
        'sync_queue',
        'ledger_blocks',
      ];
      for (const tbl of clearTables) {
        tx.prepare(`DELETE FROM ${tbl}`).run();
      }

      // Reset non-main stores while keeping default Main Store intact
      tx.prepare(`DELETE FROM stores WHERE id != 'store-main'`).run();
      tx.prepare(
        `INSERT OR IGNORE INTO stores (id, code, name, name_ar, location, is_main, status, created_at, updated_at)
         VALUES ('store-main', 'MAIN', 'Main Store', 'المستودع الرئيسي', 'HQ', 1, 'active', ?, ?)`
      ).run(ts, ts);

      if (wipeAllUsers) {
        // Delete ALL users (including Admins and Super Admins), sessions, overrides, and audit logs
        tx.prepare(`DELETE FROM sessions`).run();
        tx.prepare(`DELETE FROM user_permission_overrides`).run();
        tx.prepare(`DELETE FROM audit_logs`).run();
        tx.prepare(`DELETE FROM users`).run();
      } else if (parsed.data.remove_other_users) {
        tx.prepare(`DELETE FROM sessions WHERE user_id != ?`).run(actorRow.id);
        tx.prepare(`DELETE FROM user_permission_overrides WHERE user_id != ?`).run(actorRow.id);
        tx.prepare(`DELETE FROM users WHERE id != ?`).run(actorRow.id);
      }

      if (wipeAllUsers || parsed.data.reset_company_settings) {
        tx.prepare(
          `UPDATE company_settings
           SET company_name = 'EAN Event', company_name_ar = 'EAN Event',
               currency = 'SAR', vat_number = '', vat_rate = 15,
               allow_negative_stock = 0, require_payment_approval = 1,
               require_stock_issue_approval = 1, require_grn_approval = 1,
               updated_at = ?
           WHERE id = 1`
        ).run(ts);
      }

      tx.prepare(`UPDATE sync_state SET sync_cursor = 0, pending_downloads = 0, last_sync_at = ?, updated_at = ? WHERE id = 1`).run(ts, ts);

      if (!wipeAllUsers) {
        writeAuditLog(tx, {
          userId: actorRow.id,
          userName: actorRow.full_name,
          userRole: actorRow.role,
          deviceId: req.user!.device_id,
          action: 'SYSTEM_FRESH_START',
          module: 'Backup',
          recordId: safetyBackup.filename,
          newValue: {
            safety_backup: safetyBackup.filename,
            export_backup: exportEntry.filename,
            remove_other_users: Boolean(parsed.data.remove_other_users),
            reset_company_settings: Boolean(parsed.data.reset_company_settings),
          },
        });
      }
    });

    // Safely remove uploaded invoice/attachment files
    if (fs.existsSync(UPLOADS_DIR)) {
      const baseDir = path.resolve(UPLOADS_DIR);
      for (const entry of fs.readdirSync(baseDir)) {
        const target = path.resolve(baseDir, path.basename(entry));
        if (target.startsWith(baseDir + path.sep) && fs.statSync(target).isFile()) {
          fs.unlinkSync(target);
        }
      }
    }

    // Broadcast reset event to every online browser/computer connected via SSE
    emitUiEvent('ledger:updated', {
      tx_id: 'fresh-start',
      entity_type: 'system',
      operation: 'reset',
      remote: false,
      at: ts,
    });

    res.json({
      ok: true,
      wiped_all_users: wipeAllUsers,
      safety_backup_filename: safetyBackup.filename,
      message: wipeAllUsers
        ? 'All company data and ALL accounts (including Admin and Super Admin) have been cleared. Redirecting to first-time setup.'
        : 'All company operational data has been cleared for a fresh start. A safety backup was saved automatically.',
    });
  } catch (err) {
    res.status(500).json({ error: err instanceof Error ? err.message : 'Fresh start reset failed.' });
  }
});

// --- Audit Logs ---
adminRouter.get('/audit-logs', authenticate, requirePermission('audit.view'), (req, res) => {
  const db = getDb();
  const moduleFilter = typeof req.query.module === 'string' ? req.query.module.trim() : '';
  const search = typeof req.query.search === 'string' ? req.query.search.trim().toLowerCase() : '';
  const limit = Math.min(Math.max(parseInt(String(req.query.limit || '100'), 10) || 100, 1), 500);
  const offset = Math.max(parseInt(String(req.query.offset || '0'), 10) || 0, 0);

  const clauses: string[] = [];
  const params: Array<string | number> = [];
  if (moduleFilter && moduleFilter !== 'all') {
    clauses.push('module = ?');
    params.push(moduleFilter);
  }
  if (search) {
    clauses.push('(lower(action) LIKE ? OR lower(user_name) LIKE ? OR lower(record_id) LIKE ? OR lower(device_id) LIKE ?)');
    params.push(`%${search}%`, `%${search}%`, `%${search}%`, `%${search}%`);
  }
  const where = clauses.length > 0 ? `WHERE ${clauses.join(' AND ')}` : '';
  const totalRow = db
    .prepare(`SELECT COUNT(*) AS cnt FROM audit_logs ${where}`)
    .get(...params) as { cnt: number };
  const logs = db
    .prepare(`SELECT * FROM audit_logs ${where} ORDER BY created_at DESC LIMIT ? OFFSET ?`)
    .all(...params, limit, offset);
  res.json({ logs, total: totalRow.cnt });
});

// --- Notifications ---
adminRouter.get('/notifications', authenticate, (req, res) => {
  const db = getDb();
  const rows = db
    .prepare(`SELECT * FROM notifications ORDER BY created_at DESC LIMIT 80`)
    .all() as Array<{ target_permission: string | null; is_read: number }>;
  const filtered = rows.filter(
    (n) =>
      req.user!.role === 'super_admin' ||
      !n.target_permission ||
      req.user!.permissions.includes(n.target_permission)
  );
  res.json({
    notifications: filtered,
    unreadCount: filtered.filter((n) => n.is_read === 0).length,
  });
});

adminRouter.post('/notifications/:id/read', authenticate, (req, res) => {
  const db = getDb();
  db.prepare(`UPDATE notifications SET is_read = 1 WHERE id = ?`).run(req.params.id);
  res.json({ ok: true });
});

adminRouter.post('/notifications/read-all', authenticate, (_req, res) => {
  const db = getDb();
  db.prepare(`UPDATE notifications SET is_read = 1`).run();
  res.json({ ok: true });
});

// --- Safe Base64 File Uploads (Invoices, Delivery Notes, Receipts, Product Images) ---
adminRouter.post('/uploads', authenticate, (req, res) => {
  const schema = z.object({
    filename: z.string().trim().min(1).max(160),
    content_base64: z.string().min(10).max(7_000_000), // ~5MB max
    mime_type: z.enum(['image/png', 'image/jpeg', 'image/webp', 'application/pdf']),
  });
  const parsed = schema.safeParse(req.body);
  if (!parsed.success) {
    return res.status(400).json({ error: 'Only PNG, JPG, WEBP, or PDF files up to 5 MB are allowed.' });
  }
  const extMap: Record<string, string> = {
    'image/png': '.png',
    'image/jpeg': '.jpg',
    'image/webp': '.webp',
    'application/pdf': '.pdf',
  };
  const storedName = `${crypto.randomBytes(12).toString('hex')}${extMap[parsed.data.mime_type]}`;
  const fullPath = resolveSafeSubpath(UPLOADS_DIR, storedName);
  if (!fullPath) return res.status(400).json({ error: 'Invalid filename.' });
  const buf = Buffer.from(parsed.data.content_base64, 'base64');
  if (!matchesExpectedMagicBytes(buf, parsed.data.mime_type)) {
    return res.status(400).json({ error: 'Uploaded file contents do not match the declared image or PDF format.' });
  }
  fs.writeFileSync(fullPath, buf);
  res.status(201).json({
    filename: path.basename(parsed.data.filename),
    url: `/api/uploads/${storedName}`,
  });
});

adminRouter.get('/uploads/:filename', (req, res) => {
  const safeName = path.basename(req.params.filename);
  if (!/^[a-f0-9]{24}\.(png|jpg|webp|pdf)$/.test(safeName)) {
    return res.status(404).json({ error: 'File not found.' });
  }
  const resolved = resolveSafeSubpath(UPLOADS_DIR, safeName);
  if (!resolved || !fs.existsSync(resolved)) {
    return res.status(404).json({ error: 'File not found.' });
  }
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Content-Security-Policy', 'sandbox');
  res.sendFile(resolved);
});

// --- Bundled Delivery Artifacts (Supabase SQL, Electron Config, Docs) ---
const DELIVERY_FILES: Record<string, { label: string; relPath: string }> = {
  'readme-start': { label: 'START HERE (Bengali + English Guide)', relPath: 'README-START-HERE.txt' },
  'windows-shortcut': { label: 'Instant Windows Desktop Shortcut (.bat)', relPath: 'Install-Mizan-ERP-Shortcut.bat' },
  'windows-bat-builder': { label: '1-Click Windows .exe Builder (.bat)', relPath: 'Build-Windows-EXE-Installer.bat' },
  'github-win-workflow': { label: 'GitHub Actions Windows .exe Builder', relPath: '.github/workflows/build-windows-exe.yml' },
  'supabase-schema': { label: 'Supabase PostgreSQL Schema & RLS', relPath: 'supabase/schema.sql' },
  'electron-main': { label: 'Electron Main Process (Desktop)', relPath: 'electron/main.ts' },
  'electron-preload': { label: 'Electron Preload Bridge', relPath: 'electron/preload.ts' },
  'electron-builder': { label: 'Windows x64 Installer Config', relPath: 'electron-builder.yml' },
  'setup-guide': { label: 'Setup & Supabase Instructions', relPath: 'docs/SETUP_GUIDE.md' },
  'user-manual': { label: 'ERP User Manual', relPath: 'docs/USER_MANUAL.md' },
  'backup-guide': { label: 'Backup & Recovery Guide', relPath: 'docs/BACKUP_AND_RECOVERY.md' },
  'multi-pc-guide': { label: 'Multi-Computer Install Guide', relPath: 'docs/MULTI_COMPUTER_INSTALL.md' },
  'windows-build': { label: 'Build Windows .exe Installer', relPath: 'docs/WINDOWS_INSTALLER_BUILD.md' },
};

// Public safe cloud-connected Windows Desktop App installer (zero secrets, strictly sanitized URL)
function resolveSafeAppOrigin(rawParam: unknown, req: import('express').Request): string {
  const candidates: string[] = [];
  if (typeof rawParam === 'string' && rawParam.trim()) {
    candidates.push(rawParam.trim());
  }
  const forwardedProto = String(req.headers['x-forwarded-proto'] || '').split(',')[0].trim();
  const proto = forwardedProto === 'https' || forwardedProto === 'http' ? forwardedProto : req.protocol || 'https';
  const host = String(req.headers['x-forwarded-host'] || req.get('host') || '').split(',')[0].trim();
  if (host) {
    candidates.push(`${proto}://${host}`);
  }
  for (const candidate of candidates) {
    try {
      const parsed = new URL(candidate);
      if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') continue;
      const origin = parsed.origin;
      if (/^[a-zA-Z0-9.:/-]+$/.test(origin)) return origin;
    } catch {
      // try next candidate
    }
  }
  return 'https://ean-event.onrender.com';
}

adminRouter.get('/delivery/windows-shortcut', (req, res) => {
  const appUrl = resolveSafeAppOrigin(req.query.url, req);
  const scriptLines = [
    '@echo off',
    'setlocal',
    'title EAN Event - Windows Desktop App Installer',
    '',
    'echo ====================================================================',
    'echo   EAN Event - Windows Desktop App Installer (Shared Cloud Database)',
    'echo ====================================================================',
    'echo.',
    `set "APP_URL=${appUrl}"`,
    'set "EDGE=%ProgramFiles(x86)%\\Microsoft\\Edge\\Application\\msedge.exe"',
    'if not exist "%EDGE%" set "EDGE=%ProgramFiles%\\Microsoft\\Edge\\Application\\msedge.exe"',
    'if not exist "%EDGE%" set "EDGE=%ProgramFiles%\\Google\\Chrome\\Application\\chrome.exe"',
    'if not exist "%EDGE%" set "EDGE=%ProgramFiles(x86)%\\Google\\Chrome\\Application\\chrome.exe"',
    '',
    'if not exist "%EDGE%" (',
    '  echo [INFO] Opening EAN Event in your default browser...',
    '  start "" "%APP_URL%"',
    '  echo Bookmark this URL or install Microsoft Edge / Chrome for standalone app window mode.',
    '  pause',
    '  exit /b 0',
    ')',
    '',
    'powershell -NoProfile -ExecutionPolicy Bypass -Command ^',
    '  "$shell = New-Object -ComObject WScript.Shell;" ^',
    '  "$desktop = [Environment]::GetFolderPath(\'Desktop\') + \'\\EAN Event.lnk\';" ^',
    '  "$startMenu = [Environment]::GetFolderPath(\'Programs\') + \'\\EAN Event.lnk\';" ^',
    '  "foreach ($p in @($desktop, $startMenu)) {" ^',
    '  "  $s = $shell.CreateShortcut($p);" ^',
    '  "  $s.TargetPath = \'%EDGE%\';" ^',
    '  "  $s.Arguments = \'--app=%APP_URL%\';" ^',
    '  "  $s.Description = \'EAN Event Desktop App (Connected to Shared Cloud Database)\';" ^',
    '  "  $s.Save();" ^',
    '  "}"',
    '',
    'echo [SUCCESS] EAN Event has been installed on your computer:',
    'echo   - Desktop shortcut:     EAN Event',
    'echo   - Start Menu app:       EAN Event',
    `echo   - Live Cloud Database:  ${appUrl}`,
    'echo.',
    'echo Everyone using either this Desktop App or the website shares the SAME live data.',
    'echo Launching EAN Event now...',
    'start "" "%EDGE%" --app=%APP_URL%',
    'timeout /t 3 >nul',
    'exit /b 0',
    '',
  ];
  res.setHeader('Content-Disposition', 'attachment; filename="Install-EAN-Event-Desktop.bat"');
  res.type('application/octet-stream').send(scriptLines.join('\r\n'));
});

adminRouter.get('/delivery/files', authenticate, (_req, res) => {
  const root = process.cwd();
  const list = Object.entries(DELIVERY_FILES).map(([id, meta]) => {
    const abs = path.resolve(root, meta.relPath);
    return {
      id,
      label: meta.label,
      path: meta.relPath,
      exists: fs.existsSync(abs),
    };
  });
  res.json({ files: list });
});

adminRouter.get('/delivery/files/:id', authenticate, (req, res) => {
  const meta = DELIVERY_FILES[req.params.id];
  if (!meta) return res.status(404).json({ error: 'Artifact not found.' });
  const root = process.cwd();
  const abs = path.resolve(root, meta.relPath);
  if (!abs.startsWith(root + path.sep) || !fs.existsSync(abs)) {
    return res.status(404).json({ error: 'File not found.' });
  }
  const content = fs.readFileSync(abs, 'utf8');
  if (req.query.download === '1') {
    res.setHeader('Content-Disposition', `attachment; filename="${path.basename(meta.relPath)}"`);
    res.type('text/plain').send(content);
    return;
  }
  res.json({ id: req.params.id, label: meta.label, path: meta.relPath, content });
});

const EXCLUDED_DIRS = new Set(['node_modules', '.git', 'dist', 'dist-server', 'data', 'release', '.vite', 'aistudio', '.aistudio']);
const EXCLUDED_FILES = new Set(['.env', '.env.local', '.env.production', '.device_identity.json']);
const CRLF_EXTS = new Set(['.bat', '.cmd', '.txt']);

function addDirToZip(zip: JSZip, rootDir: string, currentDir: string) {
  const entries = fs.readdirSync(currentDir, { withFileTypes: true });
  for (const entry of entries) {
    if (EXCLUDED_FILES.has(entry.name)) continue;
    if (entry.name.endsWith('.sqlite') || entry.name.endsWith('.sqlite-wal') || entry.name.endsWith('.sqlite-shm')) continue;
    const abs = path.join(currentDir, entry.name);
    const resolved = path.resolve(abs);
    if (!resolved.startsWith(rootDir + path.sep)) continue;
    const rel = path.relative(rootDir, resolved).replace(/\\/g, '/');
    if (entry.isDirectory()) {
      if (EXCLUDED_DIRS.has(entry.name)) continue;
      addDirToZip(zip, rootDir, resolved);
    } else if (entry.isFile()) {
      const ext = path.extname(entry.name).toLowerCase();
      const zipPath = `Mizan-ERP/${rel}`;
      if (CRLF_EXTS.has(ext)) {
        const text = fs.readFileSync(resolved, 'utf8').replace(/\r?\n/g, '\r\n');
        zip.file(zipPath, text);
      } else {
        zip.file(zipPath, fs.readFileSync(resolved));
      }
    }
  }
}

adminRouter.get('/delivery/download-package', authenticate, requirePermission('settings.manage'), async (req, res) => {
  try {
    const root = path.resolve(process.cwd());
    const zip = new JSZip();
    addDirToZip(zip, root, root);
    const buffer = await zip.generateAsync({ type: 'nodebuffer', compression: 'DEFLATE', compressionOptions: { level: 6 } });

    const db = getDb();
    writeAuditLog(db, {
      userId: req.user!.id,
      userName: req.user!.full_name,
      userRole: req.user!.role,
      deviceId: req.user!.device_id,
      action: 'SOURCE_PACKAGE_DOWNLOADED',
      module: 'Settings',
      recordId: 'Mizan-ERP-Source-Package.zip',
    });

    res.setHeader('Content-Type', 'application/zip');
    res.setHeader('Content-Disposition', 'attachment; filename="Mizan-ERP-Source-Package.zip"');
    res.send(buffer);
  } catch (err) {
    res.status(500).json({ error: err instanceof Error ? err.message : 'Failed to build archive.' });
  }
});
