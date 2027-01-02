import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import { backupDatabase, closeDb, DB_PATH, getDb, nowIso, resolveSafeSubpath, UPLOADS_DIR } from './db.ts';

const BUCKET_NAME = process.env.SUPABASE_BACKUP_BUCKET?.trim() || 'ean-event-backups';
const OBJECT_NAME = 'ean_event_live.sqlite';
const MANIFEST_NAME = 'manifest.json';
const SQLITE_MAGIC = Buffer.from('SQLite format 3\0', 'ascii');
const SAFE_UPLOAD_RE = /^[a-f0-9]{24}\.(png|jpg|webp|pdf)$/;
const SAFE_HISTORY_RE = /^ean_event_\d{4}-\d{2}-\d{2}\.sqlite$/;
const KEEP_HISTORY_DAYS = 30;

interface CloudManifest {
  sha256: string;
  size_bytes: number;
  user_count: number;
  saved_at: string;
  uploads: string[];
}

let lastPushAt: string | null = null;
let lastRestoreAt: string | null = null;
let lastChecksum: string | null = null;
let lastSyncedUploadsCount = 0;
let lastError: string | null = null;
let pendingTimer: NodeJS.Timeout | null = null;
let pushInFlight = false;
let dirtyWhilePushing = false;
const uploadedAttachmentHashes = new Map<string, number>();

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
    last_checksum: lastChecksum,
    synced_uploads_count: lastSyncedUploadsCount,
    last_error: lastError,
    pushing: pushInFlight,
  };
}

function getSupabaseBase(): string {
  return process.env.SUPABASE_URL!.trim().replace(/\/+$/, '');
}

function getAuthHeaders(extra: Record<string, string> = {}): Record<string, string> {
  const key = process.env.SUPABASE_SERVICE_ROLE_KEY!.trim();
  const headers: Record<string, string> = {
    apikey: key,
    ...extra,
  };
  // New Supabase secret keys (sb_secret_...) are opaque strings, NOT JWTs:
  // sending them in Authorization: Bearer causes verification failure.
  // Only attach Authorization: Bearer for legacy JWT service_role keys (eyJ...).
  if (key.startsWith('eyJ') && !headers.Authorization) {
    headers.Authorization = `Bearer ${key}`;
  }
  return headers;
}

function formatSupabaseError(status: number, body: string): string {
  const snippet = body.slice(0, 140);
  if (status === 401 || status === 403) {
    return `Authentication rejected (${status}). Make sure SUPABASE_SERVICE_ROLE_KEY is your Secret key (sb_secret_... or legacy service_role key), not the Publishable/anon key.`;
  }
  if (status === 404 && !snippet) {
    return `Supabase Storage endpoint not found (404). Check that SUPABASE_URL looks like https://<project>.supabase.co.`;
  }
  return `Supabase Storage error (${status}): ${snippet || 'Request failed.'}`;
}

function sha256Hex(buf: Buffer): string {
  return crypto.createHash('sha256').update(buf).digest('hex');
}

export function isValidSqliteBuffer(buf: Buffer): boolean {
  return buf.length >= 100 && buf.subarray(0, 16).equals(SQLITE_MAGIC);
}

function verifySqliteFileIntegrity(filePath: string): { ok: boolean; userCount: number; message: string } {
  let testDb: DatabaseSync | null = null;
  try {
    testDb = new DatabaseSync(filePath, { readOnly: true });
    const integrityRow = testDb.prepare(`PRAGMA integrity_check`).get() as { integrity_check: string } | undefined;
    if (!integrityRow || integrityRow.integrity_check !== 'ok') {
      return { ok: false, userCount: 0, message: `Integrity check failed: ${integrityRow?.integrity_check || 'unknown'}` };
    }
    const tbl = testDb
      .prepare(`SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'users'`)
      .get() as { name: string } | undefined;
    if (!tbl) {
      return { ok: false, userCount: 0, message: 'Database snapshot is missing required users table.' };
    }
    const userCount = (testDb.prepare(`SELECT COUNT(*) AS cnt FROM users`).get() as { cnt: number }).cnt;
    return { ok: true, userCount, message: 'ok' };
  } catch (err) {
    return { ok: false, userCount: 0, message: err instanceof Error ? err.message : 'Integrity check failed.' };
  } finally {
    testDb?.close();
  }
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
      throw new Error(formatSupabaseError(created.status, txt));
    }
    return;
  }
  const txt = await check.text().catch(() => '');
  throw new Error(formatSupabaseError(check.status, txt));
}

async function uploadStorageObject(objectPath: string, body: Buffer, contentType: string): Promise<void> {
  const base = getSupabaseBase();
  const res = await fetch(
    `${base}/storage/v1/object/${encodeURIComponent(BUCKET_NAME)}/${objectPath}`,
    {
      method: 'POST',
      headers: getAuthHeaders({
        'Content-Type': contentType,
        'x-upsert': 'true',
      }),
      body: new Uint8Array(body),
    }
  );
  if (!res.ok) {
    const txt = await res.text().catch(() => '');
    throw new Error(formatSupabaseError(res.status, txt));
  }
}

async function downloadStorageObject(objectPath: string): Promise<Buffer | null> {
  const base = getSupabaseBase();
  const res = await fetch(
    `${base}/storage/v1/object/${encodeURIComponent(BUCKET_NAME)}/${objectPath}`,
    {
      method: 'GET',
      headers: getAuthHeaders(),
    }
  );
  if (res.status === 404 || res.status === 400) return null;
  if (!res.ok) {
    const txt = await res.text().catch(() => '');
    throw new Error(formatSupabaseError(res.status, txt));
  }
  return Buffer.from(await res.arrayBuffer());
}

async function syncUploadsToCloud(): Promise<string[]> {
  if (!fs.existsSync(UPLOADS_DIR)) return [];
  const baseDir = path.resolve(UPLOADS_DIR);
  const files = fs.readdirSync(baseDir).filter((name) => SAFE_UPLOAD_RE.test(path.basename(name)));

  for (const name of files) {
    const fullPath = resolveSafeSubpath(baseDir, name);
    if (!fullPath || !fs.existsSync(fullPath)) continue;
    const stat = fs.statSync(fullPath);
    if (!stat.isFile()) continue;
    if (uploadedAttachmentHashes.get(name) === stat.size) continue;

    const ext = path.extname(name).toLowerCase();
    const mime =
      ext === '.png'
        ? 'image/png'
        : ext === '.jpg'
          ? 'image/jpeg'
          : ext === '.webp'
            ? 'image/webp'
            : 'application/pdf';
    const data = fs.readFileSync(fullPath);
    await uploadStorageObject(`uploads/${name}`, data, mime);
    uploadedAttachmentHashes.set(name, stat.size);
  }
  lastSyncedUploadsCount = files.length;
  return files;
}

async function restoreMissingUploadsFromCloud(manifestUploads: string[]): Promise<number> {
  let restored = 0;
  fs.mkdirSync(UPLOADS_DIR, { recursive: true });
  for (const name of manifestUploads) {
    if (!SAFE_UPLOAD_RE.test(name)) continue;
    const dest = resolveSafeSubpath(UPLOADS_DIR, name);
    if (!dest || fs.existsSync(dest)) continue;
    const data = await downloadStorageObject(`uploads/${name}`);
    if (data && data.length > 0) {
      fs.writeFileSync(dest, data);
      uploadedAttachmentHashes.set(name, data.length);
      restored += 1;
    }
  }
  lastSyncedUploadsCount = Math.max(lastSyncedUploadsCount, manifestUploads.length);
  return restored;
}

async function pruneOldCloudHistory(): Promise<void> {
  try {
    const items = await listCloudHistory();
    if (items.length <= KEEP_HISTORY_DAYS) return;
    const toDelete = items.slice(KEEP_HISTORY_DAYS).map((i) => `history/${i.filename}`);
    const base = getSupabaseBase();
    await fetch(`${base}/storage/v1/object/${encodeURIComponent(BUCKET_NAME)}`, {
      method: 'DELETE',
      headers: getAuthHeaders({ 'Content-Type': 'application/json' }),
      body: JSON.stringify({ prefixes: toDelete }),
    });
  } catch {
    // non-fatal cleanup
  }
}

export async function listCloudHistory(): Promise<Array<{ filename: string; updated_at: string | null; size_bytes: number }>> {
  if (!isCloudSnapshotConfigured()) return [];
  try {
    const base = getSupabaseBase();
    const res = await fetch(`${base}/storage/v1/object/list/${encodeURIComponent(BUCKET_NAME)}`, {
      method: 'POST',
      headers: getAuthHeaders({ 'Content-Type': 'application/json' }),
      body: JSON.stringify({
        prefix: 'history/',
        limit: 100,
        sortBy: { column: 'name', order: 'desc' },
      }),
    });
    if (!res.ok) return [];
    const raw = (await res.json()) as Array<{
      name: string;
      updated_at?: string | null;
      metadata?: { size?: number } | null;
    }>;
    return raw
      .filter((item) => SAFE_HISTORY_RE.test(item.name))
      .map((item) => ({
        filename: item.name,
        updated_at: item.updated_at ?? null,
        size_bytes: Number(item.metadata?.size || 0),
      }))
      .sort((a, b) => b.filename.localeCompare(a.filename));
  } catch {
    return [];
  }
}

export async function restoreSnapshotFromCloudIfEmpty(): Promise<boolean> {
  if (!isCloudSnapshotConfigured()) return false;
  let tmpPath: string | null = null;
  try {
    const db = getDb();
    const row = db.prepare(`SELECT COUNT(*) AS cnt FROM users`).get() as { cnt: number };
    if (row.cnt > 0) {
      return false; // Local DB already has live users — never overwrite it!
    }

    const buf = await downloadStorageObject(OBJECT_NAME);
    if (!buf) return false;
    if (!isValidSqliteBuffer(buf)) {
      lastError = 'Downloaded cloud snapshot is not a valid SQLite file.';
      console.warn('[CloudSnapshot]', lastError);
      return false;
    }

    // Verify optional SHA-256 manifest if present
    const manifestBuf = await downloadStorageObject(MANIFEST_NAME).catch(() => null);
    let manifest: CloudManifest | null = null;
    if (manifestBuf) {
      try {
        manifest = JSON.parse(manifestBuf.toString('utf8')) as CloudManifest;
        const actualHash = sha256Hex(buf);
        if (manifest.sha256 && actualHash !== manifest.sha256) {
          lastError = 'Cloud snapshot checksum mismatch — refused to restore potentially corrupted file.';
          console.warn('[CloudSnapshot]', lastError);
          return false;
        }
        lastChecksum = actualHash;
      } catch {
        // ignore unreadable manifest
      }
    }

    tmpPath = path.join(os.tmpdir(), `ean_cloud_restore_${Date.now()}.sqlite`);
    fs.writeFileSync(tmpPath, buf);

    const check = verifySqliteFileIntegrity(tmpPath);
    if (!check.ok) {
      lastError = check.message;
      console.warn('[CloudSnapshot] Restore aborted:', lastError);
      return false;
    }

    closeDb();
    for (const suffix of ['-wal', '-shm']) {
      const side = DB_PATH + suffix;
      if (fs.existsSync(side)) fs.unlinkSync(side);
    }
    fs.mkdirSync(path.dirname(DB_PATH), { recursive: true });
    fs.copyFileSync(tmpPath, DB_PATH);

    // Re-open & automatically run non-destructive schema migrations
    getDb();

    // Restore missing invoice/receipt attachments too
    if (manifest?.uploads && Array.isArray(manifest.uploads)) {
      const restoredFiles = await restoreMissingUploadsFromCloud(manifest.uploads);
      if (restoredFiles > 0) {
        console.log(`[CloudSnapshot] Restored ${restoredFiles} attachment(s) from Supabase Storage.`);
      }
    }

    lastRestoreAt = nowIso();
    lastError = null;
    console.log(`[CloudSnapshot] Restored verified database (${check.userCount} user(s)) from Supabase Storage.`);
    return true;
  } catch (err) {
    lastError = err instanceof Error ? err.message : 'Cloud restore failed.';
    console.warn('[CloudSnapshot] Restore failed:', lastError);
    return false;
  } finally {
    if (tmpPath && fs.existsSync(tmpPath)) {
      try {
        fs.unlinkSync(tmpPath);
      } catch {
        // ignore
      }
    }
  }
}

export async function restoreFromCloudHistory(
  filename: string,
  actorName: string
): Promise<{ ok: boolean; restored_users: number; message: string }> {
  if (!isCloudSnapshotConfigured()) {
    throw new Error('Cloud persistence is not configured.');
  }
  const safeName = path.basename(filename);
  if (!SAFE_HISTORY_RE.test(safeName)) {
    throw new Error('Invalid cloud history snapshot name.');
  }

  const buf = await downloadStorageObject(`history/${safeName}`);
  if (!buf || !isValidSqliteBuffer(buf)) {
    throw new Error('Requested cloud history snapshot was not found or is invalid.');
  }

  const tmpPath = path.join(os.tmpdir(), `ean_cloud_hist_${Date.now()}.sqlite`);
  try {
    fs.writeFileSync(tmpPath, buf);
    const check = verifySqliteFileIntegrity(tmpPath);
    if (!check.ok) {
      throw new Error(check.message);
    }

    // Always create a local safety snapshot before rolling back
    backupDatabase('pre_restore', actorName, `Auto snapshot before restoring cloud history ${safeName}`);

    closeDb();
    for (const suffix of ['-wal', '-shm']) {
      const side = DB_PATH + suffix;
      if (fs.existsSync(side)) fs.unlinkSync(side);
    }
    fs.mkdirSync(path.dirname(DB_PATH), { recursive: true });
    fs.copyFileSync(tmpPath, DB_PATH);
    getDb();

    lastRestoreAt = nowIso();
    lastError = null;
    return {
      ok: true,
      restored_users: check.userCount,
      message: `Restored cloud snapshot ${safeName} (${check.userCount} user(s)).`,
    };
  } finally {
    if (fs.existsSync(tmpPath)) {
      try {
        fs.unlinkSync(tmpPath);
      } catch {
        // ignore
      }
    }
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

    const check = verifySqliteFileIntegrity(tmpPath);
    if (!check.ok) {
      throw new Error(`Refused to upload invalid database snapshot: ${check.message}`);
    }

    const buf = fs.readFileSync(tmpPath);
    const hash = sha256Hex(buf);

    // 1. Upload latest live database snapshot
    await uploadStorageObject(OBJECT_NAME, buf, 'application/octet-stream');

    // 2. Upload daily point-in-time history copy (rolling 30 days)
    const today = new Date().toISOString().slice(0, 10);
    await uploadStorageObject(`history/ean_event_${today}.sqlite`, buf, 'application/octet-stream');

    // 3. Mirror uploaded invoice/receipt attachments
    const syncedUploads = await syncUploadsToCloud();

    // 4. Write integrity manifest with SHA-256 hash & uploads list
    const manifest: CloudManifest = {
      sha256: hash,
      size_bytes: buf.length,
      user_count: check.userCount,
      saved_at: nowIso(),
      uploads: syncedUploads,
    };
    await uploadStorageObject(
      MANIFEST_NAME,
      Buffer.from(JSON.stringify(manifest, null, 2), 'utf8'),
      'application/json'
    );

    // 5. Prune history older than 30 days (non-blocking)
    pruneOldCloudHistory().catch(() => {});

    lastChecksum = hash;
    lastPushAt = manifest.saved_at;
    lastError = null;
    return {
      ok: true,
      message: `Cloud backup verified & saved (SHA-256 checked, ${syncedUploads.length} attachment(s), daily history updated).`,
    };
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
