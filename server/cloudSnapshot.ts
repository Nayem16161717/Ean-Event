import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { closeDb, DB_PATH, getDb, nowIso } from './db.ts';

const BUCKET_NAME = process.env.SUPABASE_BACKUP_BUCKET?.trim() || 'ean-event-backups';
const OBJECT_NAME = 'ean_event_live.sqlite';
const SQLITE_MAGIC = Buffer.from('SQLite format 3\0', 'ascii');

let lastPushAt: string | null = null;
let lastRestoreAt: string | null = null;
let lastError: string | null = null;
let pendingTimer: NodeJS.Timeout | null = null;
let pushInFlight = false;
let dirtyWhilePushing = false;

export function isCloudSnapshotConfigured(): boolean {
  return Boolean(
    process.env.SUPABASE_URL?.trim() && process.env.SUPABASE_SERVICE_ROLE_KEY?.trim()
  );
}

export function getCloudSnapshotStatus() {
  return {
    configured: isCloudSnapshotConfigured(),
    bucket: BUCKET_NAME,
    object: OBJECT_NAME,
    last_push_at: lastPushAt,
    last_restore_at: lastRestoreAt,
    last_error: lastError,
    pushing: pushInFlight,
  };
}

function getSupabaseBase(): string {
  return process.env.SUPABASE_URL!.trim().replace(/\/+$/, '');
}

function getAuthHeaders(extra: Record<string, string> = {}): Record<string, string> {
  const key = process.env.SUPABASE_SERVICE_ROLE_KEY!.trim();
  return {
    apikey: key,
    Authorization: `Bearer ${key}`,
    ...extra,
  };
}

async function ensurePrivateBucket(): Promise<void> {
  const base = getSupabaseBase();
  const check = await fetch(`${base}/storage/v1/bucket/${encodeURIComponent(BUCKET_NAME)}`, {
    method: 'GET',
    headers: getAuthHeaders(),
  });
  if (check.ok) return;
  if (check.status === 404 || check.status === 400) {
    const created = await fetch(`${base}/storage/v1/bucket`, {
      method: 'POST',
      headers: getAuthHeaders({ 'Content-Type': 'application/json' }),
      body: JSON.stringify({
        id: BUCKET_NAME,
        name: BUCKET_NAME,
        public: false,
      }),
    });
    if (!created.ok && created.status !== 409) {
      const txt = await created.text().catch(() => '');
      throw new Error(`Could not create storage bucket (${created.status}): ${txt.slice(0, 160)}`);
    }
    return;
  }
  const txt = await check.text().catch(() => '');
  throw new Error(`Could not access Supabase Storage (${check.status}): ${txt.slice(0, 160)}`);
}

export function isValidSqliteBuffer(buf: Buffer): boolean {
  return buf.length >= 100 && buf.subarray(0, 16).equals(SQLITE_MAGIC);
}

export async function restoreSnapshotFromCloudIfEmpty(): Promise<boolean> {
  if (!isCloudSnapshotConfigured()) return false;
  try {
    const db = getDb();
    const row = db.prepare(`SELECT COUNT(*) AS cnt FROM users`).get() as { cnt: number };
    if (row.cnt > 0) {
      return false; // Local DB already has live users — never overwrite it!
    }

    const base = getSupabaseBase();
    const res = await fetch(
      `${base}/storage/v1/object/authenticated/${encodeURIComponent(BUCKET_NAME)}/${OBJECT_NAME}`,
      {
        method: 'GET',
        headers: getAuthHeaders(),
      }
    );
    if (res.status === 404 || res.status === 400) {
      return false; // No cloud snapshot saved yet
    }
    if (!res.ok) {
      lastError = `Cloud restore HTTP ${res.status}`;
      console.warn('[CloudSnapshot] Restore skipped:', lastError);
      return false;
    }

    const buf = Buffer.from(await res.arrayBuffer());
    if (!isValidSqliteBuffer(buf)) {
      lastError = 'Downloaded cloud snapshot is not a valid SQLite file.';
      console.warn('[CloudSnapshot]', lastError);
      return false;
    }

    const tmpPath = path.join(os.tmpdir(), `ean_cloud_restore_${Date.now()}.sqlite`);
    fs.writeFileSync(tmpPath, buf);

    closeDb();
    for (const suffix of ['-wal', '-shm']) {
      const side = DB_PATH + suffix;
      if (fs.existsSync(side)) fs.unlinkSync(side);
    }
    fs.mkdirSync(path.dirname(DB_PATH), { recursive: true });
    fs.copyFileSync(tmpPath, DB_PATH);
    fs.unlinkSync(tmpPath);

    // Re-open & automatically run non-destructive schema migrations
    getDb();
    lastRestoreAt = nowIso();
    lastError = null;
    console.log('[CloudSnapshot] Restored database seamlessly from Supabase Storage.');
    return true;
  } catch (err) {
    lastError = err instanceof Error ? err.message : 'Cloud restore failed.';
    console.warn('[CloudSnapshot] Restore failed:', lastError);
    return false;
  }
}

export async function pushSnapshotToCloud(): Promise<{ ok: boolean; message: string }> {
  if (!isCloudSnapshotConfigured()) {
    return {
      ok: false,
      message: 'Cloud persistence is not configured. Add SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY in your hosting environment variables.',
    };
  }
  if (pushInFlight) {
    dirtyWhilePushing = true;
    return { ok: true, message: 'Cloud snapshot already syncing; queued follow-up save.' };
  }

  pushInFlight = true;
  const tmpPath = path.join(os.tmpdir(), `ean_cloud_push_${Date.now()}.sqlite`);
  try {
    await ensurePrivateBucket();
    const db = getDb();
    db.exec('PRAGMA wal_checkpoint(TRUNCATE);');
    const escaped = tmpPath.replace(/'/g, "''");
    db.exec(`VACUUM INTO '${escaped}';`);
    const buf = fs.readFileSync(tmpPath);

    const base = getSupabaseBase();
    const res = await fetch(
      `${base}/storage/v1/object/${encodeURIComponent(BUCKET_NAME)}/${OBJECT_NAME}`,
      {
        method: 'POST',
        headers: getAuthHeaders({
          'Content-Type': 'application/octet-stream',
          'x-upsert': 'true',
        }),
        body: buf,
      }
    );
    if (!res.ok) {
      const txt = await res.text().catch(() => '');
      throw new Error(`Upload failed (${res.status}): ${txt.slice(0, 160)}`);
    }

    lastPushAt = nowIso();
    lastError = null;
    return { ok: true, message: 'Cloud snapshot saved permanently.' };
  } catch (err) {
    lastError = err instanceof Error ? err.message : 'Cloud upload failed.';
    console.warn('[CloudSnapshot] Push failed:', lastError);
    return { ok: false, message: lastError };
  } finally {
    if (fs.existsSync(tmpPath)) {
      try {
        fs.unlinkSync(tmpPath);
      } catch {
        // ignore temp cleanup failure
      }
    }
    pushInFlight = false;
    if (dirtyWhilePushing) {
      dirtyWhilePushing = false;
      scheduleCloudSnapshotPush(3000);
    }
  }
}

export function scheduleCloudSnapshotPush(delayMs = 8000) {
  if (!isCloudSnapshotConfigured()) return;
  if (pendingTimer) clearTimeout(pendingTimer);
  pendingTimer = setTimeout(() => {
    pendingTimer = null;
    pushSnapshotToCloud().catch(() => {});
  }, delayMs);
}
