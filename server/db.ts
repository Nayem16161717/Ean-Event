import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import os from 'node:os';
import { DatabaseSync } from 'node:sqlite';
import {
  DEFAULT_ROLE_PERMISSIONS,
  ROLE_LABELS,
  ROLE_RANK,
  type RoleKey,
} from '../src/shared/permissions.ts';

export const DATA_DIR = path.resolve(process.env.ERP_DATA_DIR || './data');
export const DB_PATH = path.resolve(
  process.env.SQLITE_DB_PATH || path.join(DATA_DIR, 'mizan_erp.sqlite')
);
export const BACKUPS_DIR = path.join(DATA_DIR, 'backups');
export const UPLOADS_DIR = path.join(DATA_DIR, 'uploads');

function ensureDirs() {
  for (const dir of [DATA_DIR, BACKUPS_DIR, UPLOADS_DIR, path.dirname(DB_PATH)]) {
    if (!fs.existsSync(dir)) {
      fs.mkdirSync(dir, { recursive: true });
    }
  }
}

let dbInstance: DatabaseSync | null = null;
let localDeviceIdCache: string | null = null;

export function getDb(): DatabaseSync {
  if (!dbInstance) {
    ensureDirs();
    dbInstance = new DatabaseSync(DB_PATH);
    dbInstance.exec('PRAGMA journal_mode = WAL;');
    dbInstance.exec('PRAGMA foreign_keys = ON;');
    dbInstance.exec('PRAGMA busy_timeout = 5000;');
    initSchema(dbInstance);
  }
  return dbInstance;
}

export function closeDb() {
  if (dbInstance) {
    try {
      dbInstance.close();
    } catch {
      // ignore close errors
    }
    dbInstance = null;
  }
}

export function getLocalDeviceInfo(): {
  deviceId: string;
  deviceName: string;
  osInfo: string;
  fingerprint: string;
} {
  ensureDirs();
  const deviceFile = path.join(DATA_DIR, '.device_identity.json');
  const osInfo = `${os.type()} ${os.release()} (${os.arch()})`;
  const hostSig = crypto
    .createHash('sha256')
    .update(`${os.hostname()}|${os.platform()}|${os.arch()}|${os.cpus().length}`)
    .digest('hex');

  if (fs.existsSync(deviceFile)) {
    try {
      const parsed = JSON.parse(fs.readFileSync(deviceFile, 'utf8'));
      if (parsed.deviceId && parsed.hostSig === hostSig) {
        localDeviceIdCache = parsed.deviceId;
        return {
          deviceId: parsed.deviceId,
          deviceName: parsed.deviceName || os.hostname(),
          osInfo,
          fingerprint: hostSig,
        };
      }
      // Host signature changed (e.g., DB/identity copied to another machine): issue a new device ID!
    } catch {
      // regenerate below
    }
  }

  const newDeviceId = `DEV-${crypto.randomBytes(6).toString('hex').toUpperCase()}`;
  const payload = {
    deviceId: newDeviceId,
    deviceName: os.hostname() || 'Windows-ERP-Terminal',
    hostSig,
    createdAt: new Date().toISOString(),
  };
  fs.writeFileSync(deviceFile, JSON.stringify(payload, null, 2), { mode: 0o600 });
  localDeviceIdCache = newDeviceId;
  return {
    deviceId: newDeviceId,
    deviceName: payload.deviceName,
    osInfo,
    fingerprint: hostSig,
  };
}

export function getCachedDeviceId(): string {
  if (!localDeviceIdCache) {
    return getLocalDeviceInfo().deviceId;
  }
  return localDeviceIdCache;
}

export function newId(): string {
  return crypto.randomUUID();
}

export function nowIso(): string {
  return new Date().toISOString();
}

export interface PendingSyncEvent {
  entityType: string;
  entityId: string;
  operation: 'create' | 'update' | 'delete' | 'approve' | 'confirm' | 'reverse' | 'issue';
  txId: string;
  deviceId: string;
  payload: unknown;
}

type LedgerCommitHook = (db: DatabaseSync, events: PendingSyncEvent[]) => number[];
type LedgerAfterCommitHook = (blockIndices: number[], events: PendingSyncEvent[]) => void;

let ledgerCommitHook: LedgerCommitHook | null = null;
let ledgerAfterCommitHook: LedgerAfterCommitHook | null = null;
let activeTxEvents: PendingSyncEvent[] | null = null;
let txDepth = 0;

export function setLedgerHooks(
  onBeforeCommit: LedgerCommitHook,
  onAfterCommit: LedgerAfterCommitHook
) {
  ledgerCommitHook = onBeforeCommit;
  ledgerAfterCommitHook = onAfterCommit;
}

export function withTransaction<T>(fn: (db: DatabaseSync) => T): T {
  const db = getDb();
  const isOuter = txDepth === 0;
  if (isOuter) {
    activeTxEvents = [];
    db.exec('BEGIN IMMEDIATE;');
  }
  txDepth++;
  try {
    const result = fn(db);
    let createdBlocks: number[] = [];
    let flushedEvents: PendingSyncEvent[] = [];
    if (isOuter) {
      flushedEvents = activeTxEvents || [];
      if (flushedEvents.length > 0 && ledgerCommitHook) {
        createdBlocks = ledgerCommitHook(db, flushedEvents);
      }
      db.exec('COMMIT;');
      activeTxEvents = null;
    }
    txDepth--;
    if (isOuter && createdBlocks.length > 0 && ledgerAfterCommitHook) {
      try {
        ledgerAfterCommitHook(createdBlocks, flushedEvents);
      } catch {
        // Non-fatal: peer broadcast will retry on next sync cycle
      }
    }
    return result;
  } catch (err) {
    txDepth--;
    if (isOuter) {
      activeTxEvents = null;
      try {
        db.exec('ROLLBACK;');
      } catch {
        // ignore rollback failure if already rolled back
      }
    }
    throw err;
  }
}

export function nextSequenceNumber(
  db: DatabaseSync,
  prefix: string,
  table:
    | 'purchase_orders'
    | 'goods_receipts'
    | 'payments'
    | 'stock_requests'
    | 'suppliers'
    | 'departments'
    | 'projects'
    | 'employees',
  column:
    | 'po_number'
    | 'grn_number'
    | 'payment_number'
    | 'request_number'
    | 'supplier_code'
    | 'code'
    | 'employee_code'
): string {
  const year = new Date().getFullYear();
  const fullPrefix =
    prefix === 'SUP' || prefix === 'DEPT' || prefix === 'PRJ' || prefix === 'EMP'
      ? `${prefix}-`
      : `${prefix}-${year}-`;
  const row = db
    .prepare(
      `SELECT ${column} AS val FROM ${table} WHERE ${column} LIKE ? ORDER BY ${column} DESC LIMIT 1`
    )
    .get(`${fullPrefix}%`) as { val?: string } | undefined;

  let seq = 1;
  if (row?.val) {
    const tail = row.val.slice(fullPrefix.length);
    const parsed = parseInt(tail, 10);
    if (!Number.isNaN(parsed)) {
      seq = parsed + 1;
    }
  }
  return `${fullPrefix}${String(seq).padStart(4, '0')}`;
}

function initSchema(db: DatabaseSync) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS company_settings (
      id INTEGER PRIMARY KEY CHECK (id = 1),
      company_name TEXT NOT NULL DEFAULT 'EAN Event',
      company_name_ar TEXT NOT NULL DEFAULT 'EAN Event',
      currency TEXT NOT NULL DEFAULT 'SAR',
      vat_number TEXT NOT NULL DEFAULT '',
      vat_rate REAL NOT NULL DEFAULT 15,
      allow_negative_stock INTEGER NOT NULL DEFAULT 0,
      require_payment_approval INTEGER NOT NULL DEFAULT 1,
      require_stock_issue_approval INTEGER NOT NULL DEFAULT 1,
      require_grn_approval INTEGER NOT NULL DEFAULT 1,
      backup_frequency_hours INTEGER NOT NULL DEFAULT 24,
      backup_directory TEXT NOT NULL DEFAULT './data/backups',
      auto_sync_enabled INTEGER NOT NULL DEFAULT 1,
      updated_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS roles (
      role_key TEXT PRIMARY KEY,
      label_en TEXT NOT NULL,
      label_ar TEXT NOT NULL,
      hierarchy_rank INTEGER NOT NULL,
      is_system INTEGER NOT NULL DEFAULT 1
    );

    CREATE TABLE IF NOT EXISTS role_permissions (
      role_key TEXT NOT NULL REFERENCES roles(role_key) ON DELETE CASCADE,
      permission_key TEXT NOT NULL,
      PRIMARY KEY (role_key, permission_key)
    );

    CREATE TABLE IF NOT EXISTS departments (
      id TEXT PRIMARY KEY,
      code TEXT UNIQUE NOT NULL,
      name TEXT NOT NULL,
      name_ar TEXT NOT NULL DEFAULT '',
      manager_name TEXT NOT NULL DEFAULT '',
      version INTEGER NOT NULL DEFAULT 1,
      tx_id TEXT,
      device_id TEXT,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS projects (
      id TEXT PRIMARY KEY,
      code TEXT UNIQUE NOT NULL,
      name TEXT NOT NULL,
      name_ar TEXT NOT NULL DEFAULT '',
      department_id TEXT REFERENCES departments(id) ON DELETE SET NULL,
      status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'completed', 'on_hold')),
      version INTEGER NOT NULL DEFAULT 1,
      tx_id TEXT,
      device_id TEXT,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS employees (
      id TEXT PRIMARY KEY,
      employee_code TEXT UNIQUE NOT NULL,
      full_name TEXT NOT NULL,
      email TEXT NOT NULL DEFAULT '',
      phone TEXT NOT NULL DEFAULT '',
      job_title TEXT NOT NULL DEFAULT '',
      department_id TEXT REFERENCES departments(id) ON DELETE SET NULL,
      project_id TEXT REFERENCES projects(id) ON DELETE SET NULL,
      status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'inactive')),
      version INTEGER NOT NULL DEFAULT 1,
      tx_id TEXT,
      device_id TEXT,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS stores (
      id TEXT PRIMARY KEY,
      code TEXT UNIQUE NOT NULL,
      name TEXT NOT NULL,
      name_ar TEXT NOT NULL DEFAULT '',
      location TEXT NOT NULL DEFAULT '',
      is_main INTEGER NOT NULL DEFAULT 0,
      status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'inactive')),
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS users (
      id TEXT PRIMARY KEY,
      username TEXT UNIQUE NOT NULL,
      email TEXT UNIQUE NOT NULL,
      full_name TEXT NOT NULL,
      password_hash TEXT NOT NULL,
      role TEXT NOT NULL REFERENCES roles(role_key),
      status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'suspended')),
      department_id TEXT REFERENCES departments(id) ON DELETE SET NULL,
      last_login_at TEXT,
      version INTEGER NOT NULL DEFAULT 1,
      tx_id TEXT,
      device_id TEXT,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS user_permission_overrides (
      user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      permission_key TEXT NOT NULL,
      effect TEXT NOT NULL CHECK (effect IN ('grant', 'revoke')),
      updated_by TEXT,
      updated_at TEXT NOT NULL,
      PRIMARY KEY (user_id, permission_key)
    );

    CREATE TABLE IF NOT EXISTS devices (
      id TEXT PRIMARY KEY,
      device_id TEXT UNIQUE NOT NULL,
      device_name TEXT NOT NULL,
      os_info TEXT NOT NULL DEFAULT '',
      fingerprint_hash TEXT NOT NULL,
      registered_by TEXT,
      status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'revoked')),
      last_sync_at TEXT,
      last_seen_at TEXT NOT NULL,
      revoked_at TEXT,
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS sessions (
      token_hash TEXT PRIMARY KEY,
      user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      device_id TEXT NOT NULL,
      expires_at TEXT NOT NULL,
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS product_categories (
      id TEXT PRIMARY KEY,
      name TEXT UNIQUE NOT NULL,
      name_ar TEXT NOT NULL DEFAULT '',
      description TEXT NOT NULL DEFAULT '',
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS suppliers (
      id TEXT PRIMARY KEY,
      supplier_code TEXT UNIQUE NOT NULL,
      name TEXT NOT NULL,
      contact_person TEXT NOT NULL DEFAULT '',
      phone TEXT NOT NULL DEFAULT '',
      email TEXT NOT NULL DEFAULT '',
      address TEXT NOT NULL DEFAULT '',
      vat_number TEXT NOT NULL DEFAULT '',
      payment_terms TEXT NOT NULL DEFAULT 'Net 30',
      notes TEXT NOT NULL DEFAULT '',
      status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'inactive')),
      version INTEGER NOT NULL DEFAULT 1,
      tx_id TEXT,
      device_id TEXT,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS products (
      id TEXT PRIMARY KEY,
      sku TEXT UNIQUE NOT NULL,
      name TEXT NOT NULL,
      name_ar TEXT NOT NULL DEFAULT '',
      category_id TEXT REFERENCES product_categories(id) ON DELETE SET NULL,
      unit TEXT NOT NULL DEFAULT 'pcs',
      standard_price REAL NOT NULL DEFAULT 0 CHECK (standard_price >= 0),
      supplier_id TEXT REFERENCES suppliers(id) ON DELETE SET NULL,
      image_url TEXT NOT NULL DEFAULT '',
      barcode TEXT NOT NULL DEFAULT '',
      min_stock_level REAL NOT NULL DEFAULT 0 CHECK (min_stock_level >= 0),
      status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'inactive')),
      description TEXT NOT NULL DEFAULT '',
      version INTEGER NOT NULL DEFAULT 1,
      tx_id TEXT,
      device_id TEXT,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS purchase_orders (
      id TEXT PRIMARY KEY,
      po_number TEXT UNIQUE NOT NULL,
      order_date TEXT NOT NULL,
      supplier_id TEXT NOT NULL REFERENCES suppliers(id),
      department_id TEXT REFERENCES departments(id) ON DELETE SET NULL,
      project_id TEXT REFERENCES projects(id) ON DELETE SET NULL,
      store_id TEXT NOT NULL REFERENCES stores(id),
      total_amount REAL NOT NULL DEFAULT 0,
      status TEXT NOT NULL DEFAULT 'draft' CHECK (status IN (
        'draft', 'submitted', 'approved', 'partially_received', 'fully_received', 'closed', 'rejected', 'cancelled'
      )),
      notes TEXT NOT NULL DEFAULT '',
      created_by TEXT NOT NULL REFERENCES users(id),
      approved_by TEXT REFERENCES users(id),
      approved_at TEXT,
      version INTEGER NOT NULL DEFAULT 1,
      tx_id TEXT,
      device_id TEXT,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS purchase_order_items (
      id TEXT PRIMARY KEY,
      po_id TEXT NOT NULL REFERENCES purchase_orders(id) ON DELETE CASCADE,
      product_id TEXT NOT NULL REFERENCES products(id),
      sku TEXT NOT NULL,
      product_name TEXT NOT NULL,
      product_name_ar TEXT NOT NULL DEFAULT '',
      unit TEXT NOT NULL,
      quantity REAL NOT NULL CHECK (quantity > 0),
      unit_price REAL NOT NULL CHECK (unit_price >= 0),
      line_total REAL NOT NULL CHECK (line_total >= 0),
      received_qty REAL NOT NULL DEFAULT 0,
      damaged_qty REAL NOT NULL DEFAULT 0,
      rejected_qty REAL NOT NULL DEFAULT 0
    );

    CREATE TABLE IF NOT EXISTS goods_receipts (
      id TEXT PRIMARY KEY,
      grn_number TEXT UNIQUE NOT NULL,
      po_id TEXT NOT NULL REFERENCES purchase_orders(id),
      store_id TEXT NOT NULL REFERENCES stores(id),
      received_date TEXT NOT NULL,
      delivery_note_ref TEXT NOT NULL DEFAULT '',
      invoice_ref TEXT NOT NULL DEFAULT '',
      attachment_name TEXT NOT NULL DEFAULT '',
      attachment_url TEXT NOT NULL DEFAULT '',
      notes TEXT NOT NULL DEFAULT '',
      status TEXT NOT NULL DEFAULT 'draft' CHECK (status IN ('draft', 'confirmed', 'reversed')),
      idempotency_key TEXT UNIQUE NOT NULL,
      received_by TEXT NOT NULL REFERENCES users(id),
      confirmed_by TEXT REFERENCES users(id),
      confirmed_at TEXT,
      version INTEGER NOT NULL DEFAULT 1,
      tx_id TEXT,
      device_id TEXT,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS goods_receipt_items (
      id TEXT PRIMARY KEY,
      grn_id TEXT NOT NULL REFERENCES goods_receipts(id) ON DELETE CASCADE,
      po_item_id TEXT NOT NULL REFERENCES purchase_order_items(id),
      product_id TEXT NOT NULL REFERENCES products(id),
      ordered_qty REAL NOT NULL,
      prev_received_qty REAL NOT NULL,
      received_qty REAL NOT NULL CHECK (received_qty >= 0),
      damaged_qty REAL NOT NULL DEFAULT 0 CHECK (damaged_qty >= 0),
      rejected_qty REAL NOT NULL DEFAULT 0 CHECK (rejected_qty >= 0),
      unit_cost REAL NOT NULL CHECK (unit_cost >= 0)
    );

    CREATE TABLE IF NOT EXISTS payments (
      id TEXT PRIMARY KEY,
      payment_number TEXT UNIQUE NOT NULL,
      po_id TEXT NOT NULL REFERENCES purchase_orders(id),
      supplier_id TEXT NOT NULL REFERENCES suppliers(id),
      payment_date TEXT NOT NULL,
      amount REAL NOT NULL CHECK (amount > 0),
      method TEXT NOT NULL,
      transaction_ref TEXT NOT NULL DEFAULT '',
      attachment_name TEXT NOT NULL DEFAULT '',
      attachment_url TEXT NOT NULL DEFAULT '',
      notes TEXT NOT NULL DEFAULT '',
      approval_status TEXT NOT NULL DEFAULT 'pending' CHECK (approval_status IN ('pending', 'approved', 'rejected')),
      payment_status TEXT NOT NULL DEFAULT 'draft' CHECK (payment_status IN ('draft', 'completed', 'reversed')),
      idempotency_key TEXT UNIQUE NOT NULL,
      recorded_by TEXT NOT NULL REFERENCES users(id),
      approved_by TEXT REFERENCES users(id),
      completed_by TEXT REFERENCES users(id),
      completed_at TEXT,
      version INTEGER NOT NULL DEFAULT 1,
      tx_id TEXT,
      device_id TEXT,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS inventory_balances (
      id TEXT PRIMARY KEY,
      store_id TEXT NOT NULL REFERENCES stores(id),
      product_id TEXT NOT NULL REFERENCES products(id),
      opening_stock REAL NOT NULL DEFAULT 0,
      received_stock REAL NOT NULL DEFAULT 0,
      issued_stock REAL NOT NULL DEFAULT 0,
      transferred_in REAL NOT NULL DEFAULT 0,
      transferred_out REAL NOT NULL DEFAULT 0,
      adjustments REAL NOT NULL DEFAULT 0,
      available_stock REAL NOT NULL DEFAULT 0,
      updated_at TEXT NOT NULL,
      UNIQUE (store_id, product_id)
    );

    CREATE TABLE IF NOT EXISTS inventory_ledger (
      id TEXT PRIMARY KEY,
      store_id TEXT NOT NULL REFERENCES stores(id),
      product_id TEXT NOT NULL REFERENCES products(id),
      movement_type TEXT NOT NULL,
      quantity_delta REAL NOT NULL,
      balance_after REAL NOT NULL,
      reference_type TEXT NOT NULL,
      reference_id TEXT NOT NULL,
      reference_number TEXT NOT NULL DEFAULT '',
      idempotency_key TEXT UNIQUE,
      notes TEXT NOT NULL DEFAULT '',
      created_by TEXT REFERENCES users(id),
      device_id TEXT,
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS stock_requests (
      id TEXT PRIMARY KEY,
      request_number TEXT UNIQUE NOT NULL,
      request_type TEXT NOT NULL CHECK (request_type IN ('issue', 'transfer')),
      from_store_id TEXT NOT NULL REFERENCES stores(id),
      to_store_id TEXT REFERENCES stores(id),
      department_id TEXT REFERENCES departments(id) ON DELETE SET NULL,
      project_id TEXT REFERENCES projects(id) ON DELETE SET NULL,
      status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('draft', 'pending', 'approved', 'issued', 'rejected', 'cancelled')),
      notes TEXT NOT NULL DEFAULT '',
      requested_by TEXT NOT NULL REFERENCES users(id),
      approved_by TEXT REFERENCES users(id),
      issued_by TEXT REFERENCES users(id),
      received_by_name TEXT NOT NULL DEFAULT '',
      version INTEGER NOT NULL DEFAULT 1,
      tx_id TEXT,
      device_id TEXT,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS stock_request_items (
      id TEXT PRIMARY KEY,
      request_id TEXT NOT NULL REFERENCES stock_requests(id) ON DELETE CASCADE,
      product_id TEXT NOT NULL REFERENCES products(id),
      requested_qty REAL NOT NULL CHECK (requested_qty > 0),
      issued_qty REAL NOT NULL DEFAULT 0
    );

    CREATE TABLE IF NOT EXISTS audit_logs (
      id TEXT PRIMARY KEY,
      user_id TEXT,
      user_name TEXT NOT NULL DEFAULT 'System',
      user_role TEXT NOT NULL DEFAULT 'system',
      device_id TEXT NOT NULL DEFAULT '',
      action TEXT NOT NULL,
      module TEXT NOT NULL,
      record_id TEXT NOT NULL DEFAULT '',
      previous_value TEXT,
      new_value TEXT,
      approval_details TEXT,
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS notifications (
      id TEXT PRIMARY KEY,
      title TEXT NOT NULL,
      title_ar TEXT NOT NULL DEFAULT '',
      message TEXT NOT NULL,
      type TEXT NOT NULL DEFAULT 'info' CHECK (type IN ('info', 'warning', 'error', 'success')),
      module TEXT NOT NULL,
      record_id TEXT,
      target_permission TEXT,
      is_read INTEGER NOT NULL DEFAULT 0,
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS sync_queue (
      id TEXT PRIMARY KEY,
      tx_id TEXT UNIQUE NOT NULL,
      device_id TEXT NOT NULL,
      entity_type TEXT NOT NULL,
      entity_id TEXT NOT NULL,
      operation TEXT NOT NULL,
      payload TEXT NOT NULL,
      base_version INTEGER NOT NULL DEFAULT 1,
      status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'synced', 'conflict', 'failed')),
      retry_count INTEGER NOT NULL DEFAULT 0,
      error_message TEXT,
      created_at TEXT NOT NULL,
      synced_at TEXT
    );

    CREATE TABLE IF NOT EXISTS sync_state (
      id INTEGER PRIMARY KEY CHECK (id = 1),
      online_mode INTEGER NOT NULL DEFAULT 1,
      sync_cursor INTEGER NOT NULL DEFAULT 0,
      last_sync_at TEXT,
      pending_downloads INTEGER NOT NULL DEFAULT 0,
      updated_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS backups (
      id TEXT PRIMARY KEY,
      filename TEXT NOT NULL,
      file_path TEXT NOT NULL,
      size_bytes INTEGER NOT NULL DEFAULT 0,
      backup_type TEXT NOT NULL CHECK (backup_type IN ('manual', 'auto', 'pre_restore')),
      status TEXT NOT NULL CHECK (status IN ('completed', 'failed')),
      pending_unsynced_count INTEGER NOT NULL DEFAULT 0,
      created_by_name TEXT NOT NULL DEFAULT 'System',
      notes TEXT NOT NULL DEFAULT '',
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS p2p_config (
      id INTEGER PRIMARY KEY CHECK (id = 1),
      node_enabled INTEGER NOT NULL DEFAULT 1,
      lan_discovery_enabled INTEGER NOT NULL DEFAULT 1,
      network_id TEXT NOT NULL,
      network_secret TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS p2p_peers (
      peer_url TEXT PRIMARY KEY,
      device_id TEXT,
      device_name TEXT,
      last_seen_at TEXT,
      last_block_index INTEGER NOT NULL DEFAULT 0,
      last_error TEXT,
      status TEXT NOT NULL DEFAULT 'online' CHECK (status IN ('online', 'offline', 'unauthorized')),
      source TEXT NOT NULL DEFAULT 'manual' CHECK (source IN ('manual', 'lan_discovery', 'gossip'))
    );

    CREATE TABLE IF NOT EXISTS ledger_blocks (
      block_index INTEGER PRIMARY KEY AUTOINCREMENT,
      tx_id TEXT UNIQUE NOT NULL,
      prev_hash TEXT NOT NULL,
      block_hash TEXT UNIQUE NOT NULL,
      origin_device_id TEXT NOT NULL,
      entity_type TEXT NOT NULL,
      entity_id TEXT NOT NULL,
      operation TEXT NOT NULL,
      payload TEXT NOT NULL,
      signature TEXT NOT NULL,
      created_at TEXT NOT NULL
    );

    CREATE INDEX IF NOT EXISTS idx_products_sku ON products(sku);
    CREATE INDEX IF NOT EXISTS idx_po_status ON purchase_orders(status);
    CREATE INDEX IF NOT EXISTS idx_grn_po ON goods_receipts(po_id);
    CREATE INDEX IF NOT EXISTS idx_payments_po ON payments(po_id);
    CREATE INDEX IF NOT EXISTS idx_ledger_product ON inventory_ledger(product_id, store_id);
    CREATE INDEX IF NOT EXISTS idx_audit_created ON audit_logs(created_at DESC);
    CREATE INDEX IF NOT EXISTS idx_sync_status ON sync_queue(status);
    CREATE INDEX IF NOT EXISTS idx_blocks_tx ON ledger_blocks(tx_id);
  `);

  const ts = nowIso();

  // Structural system config only (NO fake company data!)
  db.prepare(
    `INSERT OR IGNORE INTO company_settings (id, updated_at) VALUES (1, ?)`
  ).run(ts);

  db.prepare(
    `INSERT OR IGNORE INTO sync_state (id, online_mode, sync_cursor, updated_at) VALUES (1, 1, 0, ?)`
  ).run(ts);

  const envSecret = process.env.MIZAN_P2P_NETWORK_KEY?.trim();
  const envNetId = process.env.MIZAN_P2P_NETWORK_ID?.trim();
  const existingP2p = db.prepare(`SELECT id FROM p2p_config WHERE id = 1`).get();
  if (!existingP2p) {
    const netId = envNetId || `mizan-mesh-${crypto.randomBytes(4).toString('hex')}`;
    const secret = envSecret || crypto.randomBytes(24).toString('hex');
    db.prepare(
      `INSERT INTO p2p_config (id, node_enabled, lan_discovery_enabled, network_id, network_secret, updated_at)
       VALUES (1, 1, 1, ?, ?, ?)`
    ).run(netId, secret, ts);
  }

  const roleKeys = Object.keys(DEFAULT_ROLE_PERMISSIONS) as RoleKey[];
  const insertRole = db.prepare(
    `INSERT OR IGNORE INTO roles (role_key, label_en, label_ar, hierarchy_rank, is_system) VALUES (?, ?, ?, ?, 1)`
  );
  const insertPerm = db.prepare(
    `INSERT OR IGNORE INTO role_permissions (role_key, permission_key) VALUES (?, ?)`
  );

  for (const rk of roleKeys) {
    insertRole.run(rk, ROLE_LABELS[rk].en, ROLE_LABELS[rk].ar, ROLE_RANK[rk]);
    // Seed default role permissions only when the role has none yet (preserve admin customizations)
    const countRow = db
      .prepare(`SELECT COUNT(*) AS cnt FROM role_permissions WHERE role_key = ?`)
      .get(rk) as { cnt: number };
    if (countRow.cnt === 0) {
      for (const perm of DEFAULT_ROLE_PERMISSIONS[rk]) {
        insertPerm.run(rk, perm);
      }
    }
  }

  // Ensure default Main Store location exists so inventory & POs always have a target store
  db.prepare(
    `INSERT OR IGNORE INTO stores (id, code, name, name_ar, location, is_main, status, created_at, updated_at)
     VALUES ('store-main', 'MAIN', 'Main Store', 'المستودع الرئيسي', 'HQ', 1, 'active', ?, ?)`
  ).run(ts, ts);
}

export function ensureInventoryRow(
  db: DatabaseSync,
  storeId: string,
  productId: string
) {
  db.prepare(
    `INSERT OR IGNORE INTO inventory_balances
     (id, store_id, product_id, opening_stock, received_stock, issued_stock, transferred_in, transferred_out, adjustments, available_stock, updated_at)
     VALUES (?, ?, ?, 0, 0, 0, 0, 0, 0, 0, ?)`
  ).run(newId(), storeId, productId, nowIso());
}

export function writeAuditLog(
  db: DatabaseSync,
  entry: {
    userId?: string | null;
    userName?: string;
    userRole?: string;
    deviceId?: string;
    action: string;
    module: string;
    recordId?: string;
    previousValue?: unknown;
    newValue?: unknown;
    approvalDetails?: string | null;
  }
) {
  db.prepare(
    `INSERT INTO audit_logs
     (id, user_id, user_name, user_role, device_id, action, module, record_id, previous_value, new_value, approval_details, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
  ).run(
    newId(),
    entry.userId ?? null,
    entry.userName ?? 'System',
    entry.userRole ?? 'system',
    entry.deviceId ?? getCachedDeviceId(),
    entry.action,
    entry.module,
    entry.recordId ?? '',
    entry.previousValue !== undefined ? JSON.stringify(entry.previousValue) : null,
    entry.newValue !== undefined ? JSON.stringify(entry.newValue) : null,
    entry.approvalDetails ?? null,
    nowIso()
  );
}

export function createNotification(
  db: DatabaseSync,
  input: {
    title: string;
    titleAr?: string;
    message: string;
    type?: 'info' | 'warning' | 'error' | 'success';
    module: string;
    recordId?: string | null;
    targetPermission?: string | null;
  }
) {
  db.prepare(
    `INSERT INTO notifications (id, title, title_ar, message, type, module, record_id, target_permission, is_read, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, 0, ?)`
  ).run(
    newId(),
    input.title,
    input.titleAr ?? input.title,
    input.message,
    input.type ?? 'info',
    input.module,
    input.recordId ?? null,
    input.targetPermission ?? null,
    nowIso()
  );
}

export function enqueueSyncEvent(
  db: DatabaseSync,
  input: {
    entityType: string;
    entityId: string;
    operation: 'create' | 'update' | 'delete' | 'approve' | 'confirm' | 'reverse' | 'issue';
    payload: unknown;
    baseVersion?: number;
    txId?: string;
    deviceId?: string;
  }
): string {
  const txId = input.txId || newId();
  const deviceId = input.deviceId || getCachedDeviceId();
  db.prepare(
    `INSERT OR IGNORE INTO sync_queue
     (id, tx_id, device_id, entity_type, entity_id, operation, payload, base_version, status, retry_count, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'pending', 0, ?)`
  ).run(
    newId(),
    txId,
    deviceId,
    input.entityType,
    input.entityId,
    input.operation,
    JSON.stringify(input.payload),
    input.baseVersion ?? 1,
    nowIso()
  );

  const eventObj: PendingSyncEvent = {
    entityType: input.entityType,
    entityId: input.entityId,
    operation: input.operation,
    txId,
    deviceId,
    payload: input.payload,
  };
  if (activeTxEvents) {
    activeTxEvents.push(eventObj);
  } else if (ledgerCommitHook && ledgerAfterCommitHook) {
    const indices = ledgerCommitHook(db, [eventObj]);
    if (indices.length > 0) {
      try {
        ledgerAfterCommitHook(indices, [eventObj]);
      } catch {
        // non-fatal
      }
    }
  }
  return txId;
}

export function checkAndNotifyLowStock(
  db: DatabaseSync,
  storeId: string,
  productId: string
) {
  const row = db
    .prepare(
      `SELECT p.sku, p.name, p.min_stock_level, ib.available_stock
       FROM products p
       JOIN inventory_balances ib ON ib.product_id = p.id
       WHERE p.id = ? AND ib.store_id = ?`
    )
    .get(productId, storeId) as
    | { sku: string; name: string; min_stock_level: number; available_stock: number }
    | undefined;

  if (row && row.min_stock_level > 0 && row.available_stock <= row.min_stock_level) {
    createNotification(db, {
      title: `Low Stock Alert: ${row.sku}`,
      titleAr: `تنبيه انخفاض المخزون: ${row.sku}`,
      message: `${row.name} available stock (${row.available_stock}) is at or below minimum level (${row.min_stock_level}).`,
      type: 'warning',
      module: 'Inventory',
      recordId: productId,
      targetPermission: 'inventory.view',
    });
  }
}

export function backupDatabase(
  backupType: 'manual' | 'auto' | 'pre_restore',
  createdByName: string,
  notes = ''
) {
  ensureDirs();
  const db = getDb();
  const stamp = new Date().toISOString().replace(/[:.]/g, '-');
  const filename = `mizan_erp_${backupType}_${stamp}.sqlite`;
  const targetPath = path.join(BACKUPS_DIR, filename);

  const pendingRow = db
    .prepare(`SELECT COUNT(*) AS cnt FROM sync_queue WHERE status IN ('pending','conflict','failed')`)
    .get() as { cnt: number };

  try {
    // Checkpoint WAL cleanly and copy DB atomically via VACUUM INTO
    db.exec('PRAGMA wal_checkpoint(TRUNCATE);');
    const escaped = targetPath.replace(/'/g, "''");
    db.exec(`VACUUM INTO '${escaped}';`);
    const stat = fs.statSync(targetPath);

    const id = newId();
    db.prepare(
      `INSERT INTO backups (id, filename, file_path, size_bytes, backup_type, status, pending_unsynced_count, created_by_name, notes, created_at)
       VALUES (?, ?, ?, ?, ?, 'completed', ?, ?, ?, ?)`
    ).run(
      id,
      filename,
      targetPath,
      stat.size,
      backupType,
      pendingRow.cnt,
      createdByName,
      notes,
      nowIso()
    );

    return {
      id,
      filename,
      file_path: targetPath,
      size_bytes: stat.size,
      backup_type: backupType,
      status: 'completed' as const,
      pending_unsynced_count: pendingRow.cnt,
      created_by_name: createdByName,
      notes,
      created_at: nowIso(),
    };
  } catch (err) {
    const msg = err instanceof Error ? err.message : 'Backup failed';
    createNotification(db, {
      title: 'Backup Failed',
      titleAr: 'فشل النسخ الاحتياطي',
      message: msg,
      type: 'error',
      module: 'Backup',
      targetPermission: 'backup.manage',
    });
    throw err;
  }
}

export function resolveSafeSubpath(baseDir: string, userFilename: string): string | null {
  const safeBase = path.basename(userFilename);
  const resolved = path.resolve(baseDir, safeBase);
  if (!resolved.startsWith(path.resolve(baseDir) + path.sep)) {
    return null;
  }
  return resolved;
}

export function restoreDatabaseFromFile(backupFilename: string, actorName: string) {
  const target = resolveSafeSubpath(BACKUPS_DIR, backupFilename);
  if (!target || !fs.existsSync(target)) {
    throw new Error('Backup file not found.');
  }
  // Safety backup before restore
  backupDatabase('pre_restore', actorName, `Auto snapshot before restoring ${backupFilename}`);
  closeDb();

  // Remove WAL/SHM before replacing main sqlite file
  for (const suffix of ['-wal', '-shm']) {
    const side = DB_PATH + suffix;
    if (fs.existsSync(side)) {
      fs.unlinkSync(side);
    }
  }
  fs.copyFileSync(target, DB_PATH);
  // Re-open and run schema verification
  getDb();
}

export function runDatabaseIntegrityCheck(): {
  ok: boolean;
  result: string;
  size_bytes: number;
  user_count: number;
  product_count: number;
  checked_at: string;
} {
  const db = getDb();
  const row = db.prepare(`PRAGMA integrity_check`).get() as { integrity_check: string } | undefined;
  const userCount = (db.prepare(`SELECT COUNT(*) AS cnt FROM users`).get() as { cnt: number }).cnt;
  const productCount = (db.prepare(`SELECT COUNT(*) AS cnt FROM products`).get() as { cnt: number }).cnt;
  let sizeBytes = 0;
  try {
    if (fs.existsSync(DB_PATH)) {
      sizeBytes = fs.statSync(DB_PATH).size;
    }
  } catch {
    sizeBytes = 0;
  }
  const result = row?.integrity_check || 'unknown';
  return {
    ok: result === 'ok',
    result,
    size_bytes: sizeBytes,
    user_count: userCount,
    product_count: productCount,
    checked_at: nowIso(),
  };
}

export function pruneOldAutoBackups(keepCount = 14) {
  try {
    const db = getDb();
    const autos = db
      .prepare(`SELECT id, filename FROM backups WHERE backup_type = 'auto' ORDER BY created_at DESC`)
      .all() as Array<{ id: string; filename: string }>;
    if (autos.length <= keepCount) return;
    for (const old of autos.slice(keepCount)) {
      const target = resolveSafeSubpath(BACKUPS_DIR, old.filename);
      if (target && fs.existsSync(target)) {
        try {
          fs.unlinkSync(target);
        } catch {
          // ignore
        }
      }
      db.prepare(`DELETE FROM backups WHERE id = ?`).run(old.id);
    }
  } catch {
    // non-fatal cleanup
  }
}
