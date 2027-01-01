import crypto from 'node:crypto';
import type { Request, Response, NextFunction } from 'express';
import { getDb, getLocalDeviceInfo, nowIso, newId } from './db.ts';
import { ALL_PERMISSION_KEYS, ROLE_RANK, type RoleKey } from '../src/shared/permissions.ts';
import type { AuthUser } from '../src/shared/types.ts';

declare global {
  namespace Express {
    interface Request {
      user?: AuthUser;
      sessionTokenHash?: string;
    }
  }
}

const SESSION_TTL_HOURS = 24;

export function hashPassword(password: string): string {
  const salt = crypto.randomBytes(16).toString('hex');
  const derived = crypto.scryptSync(password, salt, 64).toString('hex');
  return `${salt}:${derived}`;
}

export function verifyPassword(password: string, storedHash: string): boolean {
  const parts = storedHash.split(':');
  if (parts.length !== 2) return false;
  const [salt, keyHex] = parts;
  if (!salt || !keyHex) return false;
  try {
    const derived = crypto.scryptSync(password, salt, 64);
    const stored = Buffer.from(keyHex, 'hex');
    if (derived.length !== stored.length) return false;
    return crypto.timingSafeEqual(derived, stored);
  } catch {
    return false;
  }
}

export function hashToken(token: string): string {
  return crypto.createHash('sha256').update(token).digest('hex');
}

export function computeUserPermissions(userId: string, role: RoleKey): string[] {
  if (role === 'super_admin') {
    return [...ALL_PERMISSION_KEYS];
  }
  const db = getDb();
  const roleRows = db
    .prepare(`SELECT permission_key FROM role_permissions WHERE role_key = ?`)
    .all(role) as Array<{ permission_key: string }>;
  const perms = new Set<string>(roleRows.map((r) => r.permission_key));

  const overrides = db
    .prepare(`SELECT permission_key, effect FROM user_permission_overrides WHERE user_id = ?`)
    .all(userId) as Array<{ permission_key: string; effect: 'grant' | 'revoke' }>;

  for (const ov of overrides) {
    if (ov.effect === 'grant') {
      perms.add(ov.permission_key);
    } else if (ov.effect === 'revoke') {
      perms.delete(ov.permission_key);
    }
  }
  return Array.from(perms);
}

export function ensureCurrentDeviceRegistered(userId: string) {
  const db = getDb();
  const info = getLocalDeviceInfo();
  const existing = db
    .prepare(`SELECT id, status FROM devices WHERE device_id = ?`)
    .get(info.deviceId) as { id: string; status: string } | undefined;

  const ts = nowIso();
  if (!existing) {
    db.prepare(
      `INSERT INTO devices (id, device_id, device_name, os_info, fingerprint_hash, registered_by, status, last_seen_at, created_at)
       VALUES (?, ?, ?, ?, ?, ?, 'active', ?, ?)`
    ).run(newId(), info.deviceId, info.deviceName, info.osInfo, info.fingerprint, userId, ts, ts);
    return { ...info, status: 'active' as const };
  }
  db.prepare(`UPDATE devices SET last_seen_at = ?, os_info = ? WHERE device_id = ?`).run(
    ts,
    info.osInfo,
    info.deviceId
  );
  return { ...info, status: existing.status as 'active' | 'revoked' };
}

export function createSession(userId: string): { token: string; expiresAt: string; deviceId: string } {
  const db = getDb();
  const device = ensureCurrentDeviceRegistered(userId);
  if (device.status === 'revoked') {
    throw new Error('This device has been revoked by a Super Admin.');
  }
  const token = crypto.randomBytes(32).toString('base64url');
  const tokenHash = hashToken(token);
  const expiresAt = new Date(Date.now() + SESSION_TTL_HOURS * 3600 * 1000).toISOString();

  db.prepare(
    `INSERT INTO sessions (token_hash, user_id, device_id, expires_at, created_at)
     VALUES (?, ?, ?, ?, ?)`
  ).run(tokenHash, userId, device.deviceId, expiresAt, nowIso());

  return { token, expiresAt, deviceId: device.deviceId };
}

export function authenticate(req: Request, res: Response, next: NextFunction) {
  const header = req.headers.authorization || '';
  if (!header.startsWith('Bearer ')) {
    return res.status(401).json({ error: 'Authentication required.' });
  }
  const token = header.slice(7).trim();
  if (!token) {
    return res.status(401).json({ error: 'Authentication token missing.' });
  }

  const db = getDb();
  const tokenHash = hashToken(token);
  const session = db
    .prepare(
      `SELECT s.user_id, s.device_id, s.expires_at,
              u.username, u.email, u.full_name, u.role, u.status, u.department_id, u.last_login_at, u.created_at,
              d.name AS department_name,
              dev.device_name, dev.status AS device_status
       FROM sessions s
       JOIN users u ON u.id = s.user_id
       LEFT JOIN departments d ON d.id = u.department_id
       LEFT JOIN devices dev ON dev.device_id = s.device_id
       WHERE s.token_hash = ?`
    )
    .get(tokenHash) as
    | {
        user_id: string;
        device_id: string;
        expires_at: string;
        username: string;
        email: string;
        full_name: string;
        role: RoleKey;
        status: 'active' | 'suspended';
        department_id: string | null;
        department_name: string | null;
        last_login_at: string | null;
        created_at: string;
        device_name: string | null;
        device_status: string | null;
      }
    | undefined;

  if (!session) {
    return res.status(401).json({ error: 'Invalid or expired session.' });
  }
  if (new Date(session.expires_at).getTime() < Date.now()) {
    db.prepare(`DELETE FROM sessions WHERE token_hash = ?`).run(tokenHash);
    return res.status(401).json({ error: 'Session expired. Please sign in again.' });
  }
  if (session.status !== 'active') {
    return res.status(403).json({ error: 'Your account has been suspended.' });
  }
  if (session.device_status === 'revoked') {
    return res.status(403).json({ error: 'This device has been revoked by a Super Admin.' });
  }

  req.sessionTokenHash = tokenHash;
  req.user = {
    id: session.user_id,
    username: session.username,
    email: session.email,
    full_name: session.full_name,
    role: session.role,
    status: session.status,
    department_id: session.department_id,
    department_name: session.department_name,
    permissions: computeUserPermissions(session.user_id, session.role),
    device_id: session.device_id,
    device_name: session.device_name || 'Local Terminal',
    last_login_at: session.last_login_at,
    created_at: session.created_at,
  };
  next();
}

export function hasPermission(user: AuthUser, perm: string): boolean {
  return user.role === 'super_admin' || user.permissions.includes(perm);
}

export function requirePermission(perm: string) {
  return (req: Request, res: Response, next: NextFunction) => {
    if (!req.user) {
      return res.status(401).json({ error: 'Authentication required.' });
    }
    if (!hasPermission(req.user, perm)) {
      return res.status(403).json({
        error: `Access denied. Missing required permission: ${perm}`,
        code: 'PERMISSION_DENIED',
        required: perm,
      });
    }
    next();
  };
}

export function requireAnyPermission(perms: string[]) {
  return (req: Request, res: Response, next: NextFunction) => {
    if (!req.user) {
      return res.status(401).json({ error: 'Authentication required.' });
    }
    if (req.user.role === 'super_admin' || perms.some((p) => req.user!.permissions.includes(p))) {
      return next();
    }
    return res.status(403).json({
      error: `Access denied. Requires one of: ${perms.join(', ')}`,
      code: 'PERMISSION_DENIED',
    });
  };
}

export function canManageRole(actorRole: RoleKey, targetRole: RoleKey): boolean {
  if (actorRole === 'super_admin') return true;
  if (targetRole === 'super_admin') return false;
  return ROLE_RANK[actorRole] > ROLE_RANK[targetRole];
}

export function countActiveSuperAdmins(): number {
  const db = getDb();
  const row = db
    .prepare(`SELECT COUNT(*) AS cnt FROM users WHERE role = 'super_admin' AND status = 'active'`)
    .get() as { cnt: number };
  return row.cnt;
}

export function verifyBootstrapPasscode(supplied?: string): boolean {
  const envCode = process.env.ERP_ADMIN_BOOTSTRAP_PASSCODE?.trim();
  if (!envCode) return true;
  if (!supplied) return false;
  const a = Buffer.from(envCode);
  const b = Buffer.from(supplied);
  if (a.length !== b.length) return false;
  return crypto.timingSafeEqual(a, b);
}
