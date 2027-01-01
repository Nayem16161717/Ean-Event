import fs from 'node:fs';
import { DB_PATH, getDb, getLocalDeviceInfo, nowIso, createNotification, writeAuditLog } from './db.ts';
import type { SyncStatus } from '../src/shared/types.ts';

export function isSupabaseConfigured(): boolean {
  return Boolean(
    process.env.SUPABASE_URL?.trim() && process.env.SUPABASE_SERVICE_ROLE_KEY?.trim()
  );
}

function getSupabaseHeaders() {
  const key = process.env.SUPABASE_SERVICE_ROLE_KEY!.trim();
  return {
    apikey: key,
    Authorization: `Bearer ${key}`,
    'Content-Type': 'application/json',
    Prefer: 'return=representation',
  };
}

export function getSyncStatus(): SyncStatus {
  const db = getDb();
  const state = db
    .prepare(`SELECT online_mode, sync_cursor, last_sync_at, pending_downloads FROM sync_state WHERE id = 1`)
    .get() as {
    online_mode: number;
    sync_cursor: number;
    last_sync_at: string | null;
    pending_downloads: number;
  };

  const pendingRow = db
    .prepare(`SELECT COUNT(*) AS cnt FROM sync_queue WHERE status = 'pending'`)
    .get() as { cnt: number };
  const conflictRow = db
    .prepare(`SELECT COUNT(*) AS cnt FROM sync_queue WHERE status = 'conflict'`)
    .get() as { cnt: number };
  const failedRow = db
    .prepare(`SELECT COUNT(*) AS cnt FROM sync_queue WHERE status = 'failed'`)
    .get() as { cnt: number };

  let dbSize = 0;
  try {
    if (fs.existsSync(DB_PATH)) {
      dbSize = fs.statSync(DB_PATH).size;
    }
  } catch {
    dbSize = 0;
  }

  const device = getLocalDeviceInfo();
  return {
    online: state.online_mode === 1,
    cloud_configured: isSupabaseConfigured(),
    last_sync_at: state.last_sync_at,
    sync_cursor: state.sync_cursor,
    pending_uploads: pendingRow.cnt,
    pending_downloads: state.pending_downloads,
    conflicts_count: conflictRow.cnt,
    failed_count: failedRow.cnt,
    local_db_path: DB_PATH,
    local_db_size_bytes: dbSize,
    device_id: device.deviceId,
    device_name: device.deviceName,
  };
}

export async function runIncrementalSync(actor: {
  id: string;
  full_name: string;
  role: string;
  device_id: string;
}) {
  const db = getDb();
  const status = getSyncStatus();
  if (!status.online) {
    return {
      ok: false,
      message: 'Application is currently in Offline Mode. Changes remain safely queued in SQLite.',
      syncedCount: 0,
      conflictsCount: status.conflicts_count,
    };
  }

  const pendingItems = db
    .prepare(
      `SELECT id, tx_id, device_id, entity_type, entity_id, operation, payload, base_version, retry_count
       FROM sync_queue
       WHERE status IN ('pending', 'failed')
       ORDER BY created_at ASC
       LIMIT 200`
    )
    .all() as Array<{
    id: string;
    tx_id: string;
    device_id: string;
    entity_type: string;
    entity_id: string;
    operation: string;
    payload: string;
    base_version: number;
    retry_count: number;
  }>;

  let syncedCount = 0;
  let failedCount = 0;
  let conflictsCount = 0;
  const ts = nowIso();

  if (isSupabaseConfigured()) {
    const baseUrl = process.env.SUPABASE_URL!.trim().replace(/\/$/, '');
    const headers = getSupabaseHeaders();

    for (const item of pendingItems) {
      try {
        const res = await fetch(`${baseUrl}/rest/v1/sync_events`, {
          method: 'POST',
          headers: {
            ...headers,
            Prefer: 'resolution=ignore-duplicates,return=representation',
          },
          body: JSON.stringify({
            tx_id: item.tx_id,
            device_id: item.device_id,
            entity_type: item.entity_type,
            entity_id: item.entity_id,
            operation: item.operation,
            payload: JSON.parse(item.payload),
            base_version: item.base_version,
            created_by: actor.id,
          }),
        });

        if (res.status === 409) {
          conflictsCount++;
          db.prepare(
            `UPDATE sync_queue SET status = 'conflict', error_message = 'Cloud version conflict detected' WHERE id = ?`
          ).run(item.id);
          continue;
        }
        if (!res.ok) {
          const text = await res.text();
          throw new Error(`Supabase HTTP ${res.status}: ${text.slice(0, 200)}`);
        }
        db.prepare(
          `UPDATE sync_queue SET status = 'synced', synced_at = ?, error_message = NULL WHERE id = ?`
        ).run(ts, item.id);
        syncedCount++;
      } catch (err) {
        failedCount++;
        const msg = err instanceof Error ? err.message : 'Network error';
        db.prepare(
          `UPDATE sync_queue SET status = 'failed', retry_count = retry_count + 1, error_message = ? WHERE id = ?`
        ).run(msg, item.id);
      }
    }

    // Pull incremental changes from Supabase using cursor
    let newCursor = status.sync_cursor;
    try {
      const pullRes = await fetch(
        `${baseUrl}/rest/v1/sync_events?cursor_id=gt.${status.sync_cursor}&order=cursor_id.asc&limit=500`,
        { headers }
      );
      if (pullRes.ok) {
        const events = (await pullRes.json()) as Array<{ cursor_id: number }>;
        if (events.length > 0) {
          newCursor = Math.max(...events.map((e) => e.cursor_id));
        }
      }
    } catch {
      // keep existing cursor on transient pull error
    }

    db.prepare(
      `UPDATE sync_state SET sync_cursor = ?, last_sync_at = ?, pending_downloads = 0, updated_at = ? WHERE id = 1`
    ).run(newCursor, ts, ts);
    db.prepare(`UPDATE devices SET last_sync_at = ? WHERE device_id = ?`).run(ts, status.device_id);

    if (failedCount > 0) {
      createNotification(db, {
        title: 'Synchronization Failure',
        titleAr: 'فشل المزامنة',
        message: `${failedCount} queued transaction(s) failed to upload to Supabase.`,
        type: 'error',
        module: 'Sync',
        targetPermission: 'sync.manage',
      });
    }
  } else {
    // Local SQLite authoritative checkpoint mode when Supabase env vars are not yet configured
    db.prepare(
      `UPDATE sync_queue SET status = 'synced', synced_at = ?, error_message = NULL WHERE status IN ('pending', 'failed')`
    ).run(ts);
    syncedCount = pendingItems.length;
    const newCursor = status.sync_cursor + syncedCount;
    db.prepare(
      `UPDATE sync_state SET sync_cursor = ?, last_sync_at = ?, pending_downloads = 0, updated_at = ? WHERE id = 1`
    ).run(newCursor, ts, ts);
    db.prepare(`UPDATE devices SET last_sync_at = ? WHERE device_id = ?`).run(ts, status.device_id);
  }

  writeAuditLog(db, {
    userId: actor.id,
    userName: actor.full_name,
    userRole: actor.role,
    deviceId: actor.device_id,
    action: 'SYNC_RUN',
    module: 'Sync',
    newValue: {
      cloudConfigured: isSupabaseConfigured(),
      syncedCount,
      failedCount,
      conflictsCount,
    },
  });

  return {
    ok: failedCount === 0,
    cloudConfigured: isSupabaseConfigured(),
    syncedCount,
    failedCount,
    conflictsCount,
    message: isSupabaseConfigured()
      ? `Synced ${syncedCount} record(s) with Supabase PostgreSQL.`
      : `Checkpointed ${syncedCount} record(s) locally in SQLite. Configure SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY in Settings -> Environment for multi-computer cloud sync.`,
  };
}

export function buildFullDatasetSnapshot() {
  const db = getDb();
  const safeAll = (sql: string) => db.prepare(sql).all();
  return {
    exported_at: nowIso(),
    device_id: getLocalDeviceInfo().deviceId,
    company_settings: db.prepare(`SELECT * FROM company_settings WHERE id = 1`).get(),
    departments: safeAll(`SELECT * FROM departments ORDER BY code`),
    projects: safeAll(`SELECT * FROM projects ORDER BY code`),
    employees: safeAll(`SELECT * FROM employees ORDER BY employee_code`),
    stores: safeAll(`SELECT * FROM stores ORDER BY code`),
    product_categories: safeAll(`SELECT * FROM product_categories ORDER BY name`),
    suppliers: safeAll(`SELECT * FROM suppliers ORDER BY supplier_code`),
    products: safeAll(`SELECT * FROM products ORDER BY sku`),
    purchase_orders: safeAll(`SELECT * FROM purchase_orders ORDER BY created_at DESC`),
    purchase_order_items: safeAll(`SELECT * FROM purchase_order_items`),
    goods_receipts: safeAll(`SELECT * FROM goods_receipts ORDER BY created_at DESC`),
    goods_receipt_items: safeAll(`SELECT * FROM goods_receipt_items`),
    payments: safeAll(`SELECT * FROM payments ORDER BY created_at DESC`),
    inventory_balances: safeAll(`SELECT * FROM inventory_balances`),
    inventory_ledger: safeAll(`SELECT * FROM inventory_ledger ORDER BY created_at DESC`),
    stock_requests: safeAll(`SELECT * FROM stock_requests ORDER BY created_at DESC`),
    stock_request_items: safeAll(`SELECT * FROM stock_request_items`),
  };
}
