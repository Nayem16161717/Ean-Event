import crypto from 'node:crypto';
import dgram from 'node:dgram';
import os from 'node:os';
import type { Response as ExpressResponse } from 'express';
import type { DatabaseSync } from 'node:sqlite';
import {
  getDb,
  getLocalDeviceInfo,
  nowIso,
  setLedgerHooks,
  type PendingSyncEvent,
} from './db.ts';
import type {
  LedgerBlock,
  P2PChainVerification,
  P2PNodeStatus,
  P2PPeer,
} from '../src/shared/types.ts';

export const LAN_DISCOVERY_PORT = 38422;
const REPLAY_WINDOW_MS = 5 * 60 * 1000; // 5 minutes
const GENESIS_HASH = 'GENESIS';

export interface RowMutation {
  table: string;
  row: Record<string, unknown>;
}

export interface RawLedgerBlock {
  block_index: number;
  tx_id: string;
  prev_hash: string;
  block_hash: string;
  origin_device_id: string;
  entity_type: string;
  entity_id: string;
  operation: string;
  payload: string;
  signature: string;
  created_at: string;
}

interface P2PConfigRow {
  node_enabled: number;
  lan_discovery_enabled: number;
  network_id: string;
  network_secret: string;
  updated_at: string;
}

// Strict allowlist of ERP tables eligible for peer-to-peer replication
const ALLOWED_REPLICATION_TABLES: Record<string, { pk: string | string[]; appendOnly?: boolean; lwwCol?: string }> = {
  company_settings: { pk: 'id', lwwCol: 'updated_at' },
  roles: { pk: 'role_key' },
  role_permissions: { pk: ['role_key', 'permission_key'] },
  departments: { pk: 'id', lwwCol: 'updated_at' },
  projects: { pk: 'id', lwwCol: 'updated_at' },
  employees: { pk: 'id', lwwCol: 'updated_at' },
  stores: { pk: 'id', lwwCol: 'updated_at' },
  users: { pk: 'id', lwwCol: 'updated_at' },
  user_permission_overrides: { pk: ['user_id', 'permission_key'], lwwCol: 'updated_at' },
  product_categories: { pk: 'id' },
  suppliers: { pk: 'id', lwwCol: 'updated_at' },
  products: { pk: 'id', lwwCol: 'updated_at' },
  purchase_orders: { pk: 'id', lwwCol: 'updated_at' },
  purchase_order_items: { pk: 'id' },
  goods_receipts: { pk: 'id', appendOnly: false, lwwCol: 'confirmed_at' },
  goods_receipt_items: { pk: 'id' },
  payments: { pk: 'id', appendOnly: false, lwwCol: 'completed_at' },
  inventory_balances: { pk: ['store_id', 'product_id'], lwwCol: 'updated_at' },
  inventory_ledger: { pk: 'id', appendOnly: true },
  stock_requests: { pk: 'id', lwwCol: 'updated_at' },
  stock_request_items: { pk: 'id' },
  audit_logs: { pk: 'id', appendOnly: true },
};

const SNAPSHOT_TABLE_ORDER = [
  'company_settings',
  'roles',
  'role_permissions',
  'departments',
  'projects',
  'employees',
  'stores',
  'users',
  'user_permission_overrides',
  'product_categories',
  'suppliers',
  'products',
  'purchase_orders',
  'purchase_order_items',
  'goods_receipts',
  'goods_receipt_items',
  'payments',
  'inventory_balances',
  'inventory_ledger',
  'stock_requests',
  'stock_request_items',
  'audit_logs',
];

const tableColumnsCache = new Map<string, string[]>();
let lanSocket: dgram.Socket | null = null;
let lanBeaconTimer: ReturnType<typeof setInterval> | null = null;
let lanDiscoveryActive = false;
let localHttpPort = Number(process.env.PORT || 3000);
let peerSyncLoopTimer: ReturnType<typeof setInterval> | null = null;
let hooksRegistered = false;

// In-memory SSE clients & short-lived single-use SSE tickets (avoids exposing Bearer tokens in URLs)
const sseClients = new Set<ExpressResponse>();
const sseTickets = new Map<string, { userId: string; expiresAt: number }>();

export function issueSseTicket(userId: string): string {
  const now = Date.now();
  for (const [k, v] of sseTickets) {
    if (v.expiresAt < now) sseTickets.delete(k);
  }
  const ticket = crypto.randomBytes(24).toString('hex');
  sseTickets.set(ticket, { userId, expiresAt: now + 30_000 });
  return ticket;
}

export function consumeSseTicket(ticket: string): { userId: string } | null {
  const entry = sseTickets.get(ticket);
  if (!entry) return null;
  sseTickets.delete(ticket);
  if (entry.expiresAt < Date.now()) return null;
  return { userId: entry.userId };
}

export function registerSseClient(res: ExpressResponse) {
  sseClients.add(res);
  res.on('close', () => {
    sseClients.delete(res);
  });
}

export function emitUiEvent(event: string, data: Record<string, unknown>) {
  const payload = `event: ${event}\ndata: ${JSON.stringify(data)}\n\n`;
  for (const client of sseClients) {
    try {
      client.write(payload);
    } catch {
      sseClients.delete(client);
    }
  }
}

export function getP2PConfig(db: DatabaseSync = getDb()): P2PConfigRow {
  return db
    .prepare(
      `SELECT node_enabled, lan_discovery_enabled, network_id, network_secret, updated_at
       FROM p2p_config WHERE id = 1`
    )
    .get() as unknown as P2PConfigRow;
}

export function computeBlockHash(params: {
  prevHash: string;
  txId: string;
  originDeviceId: string;
  entityType: string;
  entityId: string;
  operation: string;
  payload: string;
  createdAt: string;
}): string {
  return crypto
    .createHash('sha256')
    .update(
      `${params.prevHash}|${params.txId}|${params.originDeviceId}|${params.entityType}|${params.entityId}|${params.operation}|${params.payload}|${params.createdAt}`
    )
    .digest('hex');
}

export function signHmac(secret: string, message: string): string {
  return crypto.createHmac('sha256', secret).update(message).digest('hex');
}

export function verifyHmac(secret: string, message: string, providedHex: string): boolean {
  if (!secret || !providedHex || !/^[0-9a-f]{64}$/i.test(providedHex)) return false;
  const expected = signHmac(secret, message);
  const a = Buffer.from(expected, 'hex');
  const b = Buffer.from(providedHex, 'hex');
  if (a.length !== b.length) return false;
  return crypto.timingSafeEqual(a, b);
}

export function verifyPeerRequestSignature(params: {
  networkId?: string;
  timestamp?: string;
  signature?: string;
  rawBody: string;
}): { ok: boolean; error?: string } {
  const cfg = getP2PConfig();
  if (!cfg.node_enabled) {
    return { ok: false, error: 'P2P node is disabled on this computer.' };
  }
  if (!params.networkId || params.networkId !== cfg.network_id) {
    return { ok: false, error: 'Network ID mismatch.' };
  }
  const ts = Number(params.timestamp);
  if (!Number.isFinite(ts) || Math.abs(Date.now() - ts) > REPLAY_WINDOW_MS) {
    return { ok: false, error: 'Expired or invalid timestamp.' };
  }
  if (!params.signature || !verifyHmac(cfg.network_secret, `${params.timestamp}.${params.rawBody}`, params.signature)) {
    return { ok: false, error: 'Invalid cryptographic peer signature.' };
  }
  return { ok: true };
}

function getTableColumns(db: DatabaseSync, table: string): string[] {
  if (!ALLOWED_REPLICATION_TABLES[table]) {
    throw new Error(`Disallowed replication table: ${table}`);
  }
  const cached = tableColumnsCache.get(table);
  if (cached) return cached;
  const cols = (db.prepare(`PRAGMA table_info(${table})`).all() as Array<{ name: string }>).map(
    (c) => c.name
  );
  tableColumnsCache.set(table, cols);
  return cols;
}

function fetchRow(db: DatabaseSync, table: string, whereCol: string, id: string | number): Record<string, unknown> | null {
  if (!ALLOWED_REPLICATION_TABLES[table]) return null;
  const cols = getTableColumns(db, table);
  if (!cols.includes(whereCol)) return null;
  const row = db.prepare(`SELECT * FROM ${table} WHERE ${whereCol} = ?`).get(id) as Record<string, unknown> | undefined;
  return row ?? null;
}

function fetchRows(db: DatabaseSync, table: string, whereCol: string, id: string | number): Array<Record<string, unknown>> {
  if (!ALLOWED_REPLICATION_TABLES[table]) return [];
  const cols = getTableColumns(db, table);
  if (!cols.includes(whereCol)) return [];
  return db.prepare(`SELECT * FROM ${table} WHERE ${whereCol} = ?`).all(id) as Array<Record<string, unknown>>;
}

function captureEventMutations(db: DatabaseSync, ev: PendingSyncEvent): RowMutation[] {
  const mutations: RowMutation[] = [];
  const push = (table: string, row: Record<string, unknown> | null) => {
    if (row) mutations.push({ table, row });
  };
  const pushAll = (table: string, rows: Array<Record<string, unknown>>) => {
    for (const r of rows) mutations.push({ table, row: r });
  };

  switch (ev.entityType) {
    case 'company_settings':
      push('company_settings', fetchRow(db, 'company_settings', 'id', 1));
      break;
    case 'products': {
      const prod = fetchRow(db, 'products', 'id', ev.entityId);
      push('products', prod);
      if (prod?.category_id) {
        push('product_categories', fetchRow(db, 'product_categories', 'id', String(prod.category_id)));
      }
      pushAll('inventory_balances', fetchRows(db, 'inventory_balances', 'product_id', ev.entityId));
      break;
    }
    case 'suppliers':
      push('suppliers', fetchRow(db, 'suppliers', 'id', ev.entityId));
      break;
    case 'purchase_orders': {
      push('purchase_orders', fetchRow(db, 'purchase_orders', 'id', ev.entityId));
      pushAll('purchase_order_items', fetchRows(db, 'purchase_order_items', 'po_id', ev.entityId));
      break;
    }
    case 'goods_receipts': {
      const grn = fetchRow(db, 'goods_receipts', 'id', ev.entityId);
      push('goods_receipts', grn);
      const grnItems = fetchRows(db, 'goods_receipt_items', 'grn_id', ev.entityId);
      pushAll('goods_receipt_items', grnItems);
      if (grn?.po_id) {
        push('purchase_orders', fetchRow(db, 'purchase_orders', 'id', String(grn.po_id)));
        pushAll('purchase_order_items', fetchRows(db, 'purchase_order_items', 'po_id', String(grn.po_id)));
      }
      const ledgerRows = fetchRows(db, 'inventory_ledger', 'reference_id', ev.entityId);
      pushAll('inventory_ledger', ledgerRows);
      const seenProd = new Set<string>();
      for (const item of grnItems) {
        const pid = String(item.product_id || '');
        if (pid && !seenProd.has(pid)) {
          seenProd.add(pid);
          pushAll('inventory_balances', fetchRows(db, 'inventory_balances', 'product_id', pid));
        }
      }
      break;
    }
    case 'payments': {
      const pay = fetchRow(db, 'payments', 'id', ev.entityId);
      push('payments', pay);
      if (pay?.po_id) {
        push('purchase_orders', fetchRow(db, 'purchase_orders', 'id', String(pay.po_id)));
      }
      break;
    }
    case 'stock_requests': {
      const sr = fetchRow(db, 'stock_requests', 'id', ev.entityId);
      push('stock_requests', sr);
      const srItems = fetchRows(db, 'stock_request_items', 'request_id', ev.entityId);
      pushAll('stock_request_items', srItems);
      pushAll('inventory_ledger', fetchRows(db, 'inventory_ledger', 'reference_id', ev.entityId));
      for (const item of srItems) {
        if (item.product_id) {
          pushAll('inventory_balances', fetchRows(db, 'inventory_balances', 'product_id', String(item.product_id)));
        }
      }
      break;
    }
    case 'inventory_balances': {
      pushAll('inventory_balances', fetchRows(db, 'inventory_balances', 'product_id', ev.entityId));
      const latestLedger = db
        .prepare(`SELECT * FROM inventory_ledger WHERE product_id = ? ORDER BY created_at DESC LIMIT 5`)
        .all(ev.entityId) as Array<Record<string, unknown>>;
      pushAll('inventory_ledger', latestLedger);
      break;
    }
    case 'users': {
      push('users', fetchRow(db, 'users', 'id', ev.entityId));
      pushAll('user_permission_overrides', fetchRows(db, 'user_permission_overrides', 'user_id', ev.entityId));
      break;
    }
    case 'departments':
      push('departments', fetchRow(db, 'departments', 'id', ev.entityId));
      break;
    case 'projects':
      push('projects', fetchRow(db, 'projects', 'id', ev.entityId));
      break;
    case 'employees':
      push('employees', fetchRow(db, 'employees', 'id', ev.entityId));
      break;
    case 'stores':
      push('stores', fetchRow(db, 'stores', 'id', ev.entityId));
      break;
    case 'product_categories':
      push('product_categories', fetchRow(db, 'product_categories', 'id', ev.entityId));
      break;
    default: {
      if (ALLOWED_REPLICATION_TABLES[ev.entityType]) {
        push(ev.entityType, fetchRow(db, ev.entityType, 'id', ev.entityId));
      }
      break;
    }
  }

  return mutations;
}

export function appendLedgerBlocksForEvents(db: DatabaseSync, events: PendingSyncEvent[]): number[] {
  const cfg = getP2PConfig(db);
  if (!cfg.node_enabled) return [];

  const createdIndices: number[] = [];
  for (const ev of events) {
    const existing = db.prepare(`SELECT block_index FROM ledger_blocks WHERE tx_id = ?`).get(ev.txId);
    if (existing) continue;

    const head = db
      .prepare(`SELECT block_hash FROM ledger_blocks ORDER BY block_index DESC LIMIT 1`)
      .get() as { block_hash: string } | undefined;
    const prevHash = head?.block_hash || GENESIS_HASH;

    const mutations = captureEventMutations(db, ev);
    const createdAt = nowIso();
    const payloadObj = {
      mutations,
      summary: ev.payload ?? null,
    };
    const payloadJson = JSON.stringify(payloadObj);

    const blockHash = computeBlockHash({
      prevHash,
      txId: ev.txId,
      originDeviceId: ev.deviceId,
      entityType: ev.entityType,
      entityId: ev.entityId,
      operation: ev.operation,
      payload: payloadJson,
      createdAt,
    });
    const signature = signHmac(cfg.network_secret, blockHash);

    const info = db
      .prepare(
        `INSERT INTO ledger_blocks
         (tx_id, prev_hash, block_hash, origin_device_id, entity_type, entity_id, operation, payload, signature, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
      )
      .run(
        ev.txId,
        prevHash,
        blockHash,
        ev.deviceId,
        ev.entityType,
        ev.entityId,
        ev.operation,
        payloadJson,
        signature,
        createdAt
      );
    createdIndices.push(Number(info.lastInsertRowid));
  }
  return createdIndices;
}

function upsertReplicatedRow(db: DatabaseSync, mutation: RowMutation): boolean {
  const meta = ALLOWED_REPLICATION_TABLES[mutation.table];
  if (!meta) return false;
  const validCols = new Set(getTableColumns(db, mutation.table));
  const entries = Object.entries(mutation.row).filter(([k]) => validCols.has(k));
  if (entries.length === 0) return false;

  // For append-only tables, never overwrite an existing row
  if (meta.appendOnly && typeof meta.pk === 'string' && mutation.row[meta.pk] !== undefined) {
    const existing = db
      .prepare(`SELECT 1 FROM ${mutation.table} WHERE ${meta.pk} = ?`)
      .get(mutation.row[meta.pk] as string | number);
    if (existing) return false;
  }

  // Deterministic Last-Write-Wins when both nodes updated the same mutable record offline
  if (meta.lwwCol && typeof meta.pk === 'string' && mutation.row[meta.pk] !== undefined && validCols.has(meta.lwwCol)) {
    const localRow = db
      .prepare(`SELECT ${meta.lwwCol} AS ts FROM ${mutation.table} WHERE ${meta.pk} = ?`)
      .get(mutation.row[meta.pk] as string | number) as { ts?: string | null } | undefined;
    const remoteTs = String(mutation.row[meta.lwwCol] ?? '');
    if (localRow?.ts && remoteTs && String(localRow.ts) > remoteTs) {
      return false; // local copy is newer
    }
  }

  const colNames = entries.map(([k]) => k);
  const placeholders = colNames.map(() => '?').join(', ');
  const values = entries.map(([, v]) => (v === undefined ? null : (v as string | number | null | Uint8Array)));

  db.prepare(
    `INSERT OR REPLACE INTO ${mutation.table} (${colNames.join(', ')}) VALUES (${placeholders})`
  ).run(...values);
  return true;
}

export function applyIncomingBlock(block: RawLedgerBlock): {
  applied: boolean;
  duplicate?: boolean;
  error?: string;
} {
  const db = getDb();
  const cfg = getP2PConfig(db);

  // 1. Verify block hash integrity
  const expectedHash = computeBlockHash({
    prevHash: block.prev_hash,
    txId: block.tx_id,
    originDeviceId: block.origin_device_id,
    entityType: block.entity_type,
    entityId: block.entity_id,
    operation: block.operation,
    payload: block.payload,
    createdAt: block.created_at,
  });
  if (expectedHash !== block.block_hash) {
    return { applied: false, error: `Block hash mismatch for tx ${block.tx_id}` };
  }

  // 2. Verify HMAC signature with shared network key
  if (!verifyHmac(cfg.network_secret, block.block_hash, block.signature)) {
    return { applied: false, error: `Invalid block signature for tx ${block.tx_id}` };
  }

  // 3. Idempotency check
  const exists = db.prepare(`SELECT block_index FROM ledger_blocks WHERE tx_id = ?`).get(block.tx_id);
  if (exists) {
    return { applied: false, duplicate: true };
  }

  let parsedPayload: { mutations?: RowMutation[] };
  try {
    parsedPayload = JSON.parse(block.payload) as { mutations?: RowMutation[] };
  } catch {
    return { applied: false, error: 'Malformed block payload JSON.' };
  }

  const mutations = Array.isArray(parsedPayload.mutations) ? parsedPayload.mutations : [];

  db.exec('PRAGMA foreign_keys = OFF;');
  db.exec('BEGIN IMMEDIATE;');
  try {
    for (const mut of mutations) {
      if (mut && typeof mut.table === 'string' && mut.row && typeof mut.row === 'object') {
        upsertReplicatedRow(db, mut);
      }
    }

    // Re-chain onto local tip if concurrent branches merged, preserving original signed hash record
    db.prepare(
      `INSERT OR IGNORE INTO ledger_blocks
       (tx_id, prev_hash, block_hash, origin_device_id, entity_type, entity_id, operation, payload, signature, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    ).run(
      block.tx_id,
      block.prev_hash,
      block.block_hash,
      block.origin_device_id,
      block.entity_type,
      block.entity_id,
      block.operation,
      block.payload,
      block.signature,
      block.created_at
    );

    // Ensure origin peer appears in devices registry
    db.prepare(
      `INSERT OR IGNORE INTO devices (id, device_id, device_name, os_info, registered_by, status, last_seen_at, created_at)
       VALUES (?, ?, ?, 'Peer Node', 'p2p-mesh', 'active', ?, ?)`
    ).run(
      crypto.randomUUID(),
      block.origin_device_id,
      `Peer ${block.origin_device_id}`,
      nowIso(),
      nowIso()
    );
    db.prepare(`UPDATE devices SET last_sync_at = ?, last_seen_at = ? WHERE device_id = ?`).run(
      nowIso(),
      nowIso(),
      block.origin_device_id
    );

    db.exec('COMMIT;');
  } catch (err) {
    try {
      db.exec('ROLLBACK;');
    } catch {
      // ignore
    }
    throw err;
  } finally {
    db.exec('PRAGMA foreign_keys = ON;');
  }

  emitUiEvent('ledger:updated', {
    tx_id: block.tx_id,
    entity_type: block.entity_type,
    operation: block.operation,
    origin_device_id: block.origin_device_id,
    remote: true,
    at: nowIso(),
  });

  return { applied: true };
}

export function verifyLedgerChain(): P2PChainVerification {
  const db = getDb();
  const cfg = getP2PConfig(db);
  const blocks = db
    .prepare(
      `SELECT block_index, tx_id, prev_hash, block_hash, origin_device_id, entity_type, entity_id, operation, payload, signature, created_at
       FROM ledger_blocks
       ORDER BY block_index ASC`
    )
    .all() as unknown as RawLedgerBlock[];

  if (blocks.length === 0) {
    return {
      valid: true,
      total_blocks: 0,
      head_hash: GENESIS_HASH,
      broken_at: null,
      reason: null,
    };
  }

  const knownHashes = new Set<string>([GENESIS_HASH]);
  for (const b of blocks) {
    const recomputed = computeBlockHash({
      prevHash: b.prev_hash,
      txId: b.tx_id,
      originDeviceId: b.origin_device_id,
      entityType: b.entity_type,
      entityId: b.entity_id,
      operation: b.operation,
      payload: b.payload,
      createdAt: b.created_at,
    });
    if (recomputed !== b.block_hash) {
      return {
        valid: false,
        total_blocks: blocks.length,
        head_hash: blocks[blocks.length - 1].block_hash,
        broken_at: b.block_index,
        reason: `Block #${b.block_index} content hash mismatch (possible tampering).`,
      };
    }
    if (!knownHashes.has(b.prev_hash)) {
      return {
        valid: false,
        total_blocks: blocks.length,
        head_hash: blocks[blocks.length - 1].block_hash,
        broken_at: b.block_index,
        reason: `Block #${b.block_index} links to unknown parent hash.`,
      };
    }
    if (!verifyHmac(cfg.network_secret, b.block_hash, b.signature)) {
      return {
        valid: false,
        total_blocks: blocks.length,
        head_hash: blocks[blocks.length - 1].block_hash,
        broken_at: b.block_index,
        reason: `Block #${b.block_index} HMAC signature verification failed.`,
      };
    }
    knownHashes.add(b.block_hash);
  }

  return {
    valid: true,
    total_blocks: blocks.length,
    head_hash: blocks[blocks.length - 1].block_hash,
    broken_at: null,
    reason: null,
  };
}

export function getChainHead(db: DatabaseSync = getDb()): { block_index: number; block_hash: string } {
  const row = db
    .prepare(`SELECT block_index, block_hash FROM ledger_blocks ORDER BY block_index DESC LIMIT 1`)
    .get() as { block_index: number; block_hash: string } | undefined;
  return row || { block_index: 0, block_hash: GENESIS_HASH };
}

export function getLanUrls(port: number = localHttpPort): string[] {
  const urls: string[] = [];
  const nets = os.networkInterfaces();
  for (const name of Object.keys(nets)) {
    for (const net of nets[name] || []) {
      if (net.family === 'IPv4' && !net.internal && net.address && !net.address.startsWith('169.254.')) {
        urls.push(`http://${net.address}:${port}`);
      }
    }
  }
  return urls;
}

export function validatePeerUrl(rawUrl: string): string {
  let parsed: URL;
  try {
    parsed = new URL(rawUrl.trim());
  } catch {
    throw new Error('Invalid peer URL format. Example: http://192.168.1.25:38421');
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    throw new Error('Only http:// or https:// peer URLs are allowed.');
  }
  const host = parsed.hostname.toLowerCase();
  if (host === '169.254.169.254' || host === 'metadata.google.internal' || host === '0.0.0.0') {
    throw new Error('Link-local metadata and wildcard addresses are blocked.');
  }
  return parsed.origin;
}

function buildSignedHeaders(rawBody: string): Record<string, string> {
  const cfg = getP2PConfig();
  const device = getLocalDeviceInfo();
  const timestamp = String(Date.now());
  const signature = signHmac(cfg.network_secret, `${timestamp}.${rawBody}`);
  return {
    'Content-Type': 'application/json',
    'X-Mizan-Network-Id': cfg.network_id,
    'X-Mizan-Device-Id': device.deviceId,
    'X-Mizan-Timestamp': timestamp,
    'X-Mizan-Signature': signature,
  };
}

async function signedPeerFetch(
  peerUrl: string,
  method: 'GET' | 'POST',
  apiPath: string,
  bodyObj?: unknown,
  timeoutMs = 8000
): Promise<Response> {
  const safeOrigin = validatePeerUrl(peerUrl);
  const rawBody = bodyObj !== undefined ? JSON.stringify(bodyObj) : '';
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const res = await fetch(`${safeOrigin}${apiPath}`, {
      method,
      headers: buildSignedHeaders(rawBody),
      body: method === 'POST' ? rawBody : undefined,
      signal: controller.signal,
    });
    return res;
  } finally {
    clearTimeout(timer);
  }
}

export function listPeers(): P2PPeer[] {
  return getDb()
    .prepare(
      `SELECT peer_url, device_id, device_name, last_seen_at, last_block_index, last_error, status, source
       FROM p2p_peers ORDER BY status = 'online' DESC, last_seen_at DESC`
    )
    .all() as unknown as P2PPeer[];
}

export function listRecentBlocks(limit = 50): LedgerBlock[] {
  const rows = getDb()
    .prepare(
      `SELECT block_index, tx_id, prev_hash, block_hash, origin_device_id, entity_type, entity_id, operation, payload, created_at
       FROM ledger_blocks ORDER BY block_index DESC LIMIT ?`
    )
    .all(Math.min(Math.max(limit, 1), 200)) as unknown as RawLedgerBlock[];

  return rows.map((r) => {
    let rowCount = 0;
    try {
      const p = JSON.parse(r.payload) as { mutations?: unknown[] };
      rowCount = Array.isArray(p.mutations) ? p.mutations.length : 0;
    } catch {
      rowCount = 0;
    }
    return {
      block_index: r.block_index,
      tx_id: r.tx_id,
      prev_hash: r.prev_hash,
      block_hash: r.block_hash,
      origin_device_id: r.origin_device_id,
      entity_type: r.entity_type,
      entity_id: r.entity_id,
      operation: r.operation,
      created_at: r.created_at,
      row_count: rowCount,
    };
  });
}

export function exportFullMeshSnapshot() {
  const db = getDb();
  const cfg = getP2PConfig(db);
  const device = getLocalDeviceInfo();
  const tables: Record<string, Array<Record<string, unknown>>> = {};

  for (const table of SNAPSHOT_TABLE_ORDER) {
    tables[table] = db.prepare(`SELECT * FROM ${table}`).all() as Array<Record<string, unknown>>;
  }

  const blocks = db
    .prepare(
      `SELECT block_index, tx_id, prev_hash, block_hash, origin_device_id, entity_type, entity_id, operation, payload, signature, created_at
       FROM ledger_blocks ORDER BY block_index ASC`
    )
    .all() as unknown as RawLedgerBlock[];

  return {
    exported_at: nowIso(),
    network_id: cfg.network_id,
    origin_device_id: device.deviceId,
    origin_device_name: device.deviceName,
    head: getChainHead(db),
    tables,
    blocks,
  };
}

export function importFullMeshSnapshot(snapshot: {
  network_id: string;
  tables: Record<string, Array<Record<string, unknown>>>;
  blocks: RawLedgerBlock[];
}): { tablesImported: number; blocksImported: number } {
  const db = getDb();
  const cfg = getP2PConfig(db);

  if (snapshot.network_id !== cfg.network_id) {
    throw new Error('Snapshot Network ID does not match this node.');
  }

  // Verify every block's hash and HMAC signature BEFORE touching local SQLite!
  const knownHashes = new Set<string>([GENESIS_HASH]);
  for (const b of snapshot.blocks || []) {
    const expected = computeBlockHash({
      prevHash: b.prev_hash,
      txId: b.tx_id,
      originDeviceId: b.origin_device_id,
      entityType: b.entity_type,
      entityId: b.entity_id,
      operation: b.operation,
      payload: b.payload,
      createdAt: b.created_at,
    });
    if (expected !== b.block_hash) {
      throw new Error(`Snapshot rejected: block #${b.block_index} hash integrity mismatch.`);
    }
    if (!verifyHmac(cfg.network_secret, b.block_hash, b.signature)) {
      throw new Error(`Snapshot rejected: block #${b.block_index} signature verification failed.`);
    }
    if (!knownHashes.has(b.prev_hash)) {
      throw new Error(`Snapshot rejected: broken chain link at block #${b.block_index}.`);
    }
    knownHashes.add(b.block_hash);
  }

  let tablesImported = 0;
  let blocksImported = 0;

  db.exec('PRAGMA foreign_keys = OFF;');
  db.exec('BEGIN IMMEDIATE;');
  try {
    for (const table of SNAPSHOT_TABLE_ORDER) {
      const rows = snapshot.tables?.[table];
      if (!Array.isArray(rows) || rows.length === 0) continue;
      for (const row of rows) {
        if (row && typeof row === 'object') {
          upsertReplicatedRow(db, { table, row });
        }
      }
      tablesImported++;
    }

    for (const b of snapshot.blocks || []) {
      const res = db
        .prepare(
          `INSERT OR IGNORE INTO ledger_blocks
           (tx_id, prev_hash, block_hash, origin_device_id, entity_type, entity_id, operation, payload, signature, created_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
        )
        .run(
          b.tx_id,
          b.prev_hash,
          b.block_hash,
          b.origin_device_id,
          b.entity_type,
          b.entity_id,
          b.operation,
          b.payload,
          b.signature,
          b.created_at
        );
      if (res.changes > 0) blocksImported++;
    }

    db.exec('COMMIT;');
  } catch (err) {
    try {
      db.exec('ROLLBACK;');
    } catch {
      // ignore
    }
    throw err;
  } finally {
    db.exec('PRAGMA foreign_keys = ON;');
  }

  emitUiEvent('ledger:updated', {
    tx_id: 'full-snapshot',
    entity_type: 'snapshot',
    operation: 'sync',
    remote: true,
    at: nowIso(),
  });

  return { tablesImported, blocksImported };
}

function recordDiscoveredPeer(peerUrl: string, deviceId: string | null, deviceName: string | null, source: 'manual' | 'lan_discovery' | 'gossip') {
  try {
    const safeOrigin = validatePeerUrl(peerUrl);
    const localDevice = getLocalDeviceInfo();
    if (deviceId && deviceId === localDevice.deviceId) return;
    const localUrls = new Set(getLanUrls(localHttpPort));
    if (localUrls.has(safeOrigin)) return;

    getDb()
      .prepare(
        `INSERT INTO p2p_peers (peer_url, device_id, device_name, last_seen_at, status, source)
         VALUES (?, ?, ?, ?, 'online', ?)
         ON CONFLICT(peer_url) DO UPDATE SET
           device_id = COALESCE(excluded.device_id, p2p_peers.device_id),
           device_name = COALESCE(excluded.device_name, p2p_peers.device_name),
           last_seen_at = excluded.last_seen_at`
      )
      .run(safeOrigin, deviceId, deviceName, nowIso(), source);
  } catch {
    // ignore invalid discovered peer URLs
  }
}

export async function syncWithPeer(peerUrl: string): Promise<{
  ok: boolean;
  peer_url: string;
  pulled: number;
  pushed: number;
  error?: string;
}> {
  const safeOrigin = validatePeerUrl(peerUrl);
  const db = getDb();
  const cfg = getP2PConfig(db);
  if (!cfg.node_enabled) {
    return { ok: false, peer_url: safeOrigin, pulled: 0, pushed: 0, error: 'Node disabled.' };
  }

  try {
    const helloRes = await signedPeerFetch(safeOrigin, 'GET', '/api/p2p/peer/hello');
    if (helloRes.status === 401 || helloRes.status === 403) {
      db.prepare(
        `UPDATE p2p_peers SET status = 'unauthorized', last_error = 'Network ID or Key rejected', last_seen_at = ? WHERE peer_url = ?`
      ).run(nowIso(), safeOrigin);
      return { ok: false, peer_url: safeOrigin, pulled: 0, pushed: 0, error: 'Peer rejected Network Key (401).' };
    }
    if (!helloRes.ok) {
      throw new Error(`HTTP ${helloRes.status}`);
    }

    const hello = (await helloRes.json()) as {
      device_id: string;
      device_name: string;
      head: { block_index: number; block_hash: string };
      peers?: Array<{ peer_url: string; device_id?: string | null; device_name?: string | null }>;
    };

    const localDevice = getLocalDeviceInfo();
    if (hello.device_id === localDevice.deviceId) {
      return { ok: true, peer_url: safeOrigin, pulled: 0, pushed: 0 };
    }

    // Peer gossip discovery (just like Bitcoin nodes sharing peer lists)
    if (Array.isArray(hello.peers)) {
      for (const p of hello.peers.slice(0, 20)) {
        if (p?.peer_url) recordDiscoveredPeer(p.peer_url, p.device_id ?? null, p.device_name ?? null, 'gossip');
      }
    }

    // Pull missing blocks from peer in batches
    let pulled = 0;
    const peerHeadIndex = hello.head?.block_index ?? 0;
    const pullCursorRes = await signedPeerFetch(safeOrigin, 'GET', `/api/p2p/peer/blocks?after=0`);
    if (pullCursorRes.ok) {
      const pullData = (await pullCursorRes.json()) as { blocks: RawLedgerBlock[] };
      for (const block of pullData.blocks || []) {
        const res = applyIncomingBlock(block);
        if (res.applied) pulled++;
      }
    }

    // Push any local blocks the peer doesn't have yet
    let pushed = 0;
    const localBlocks = db
      .prepare(
        `SELECT block_index, tx_id, prev_hash, block_hash, origin_device_id, entity_type, entity_id, operation, payload, signature, created_at
         FROM ledger_blocks ORDER BY block_index ASC`
      )
      .all() as unknown as RawLedgerBlock[];

    if (localBlocks.length > 0) {
      const pushRes = await signedPeerFetch(safeOrigin, 'POST', '/api/p2p/peer/push', {
        blocks: localBlocks,
      });
      if (pushRes.ok) {
        const pushData = (await pushRes.json()) as { applied?: number };
        pushed = pushData.applied ?? 0;
      }
    }

    db.prepare(
      `INSERT INTO p2p_peers (peer_url, device_id, device_name, last_seen_at, last_block_index, last_error, status, source)
       VALUES (?, ?, ?, ?, ?, NULL, 'online', 'manual')
       ON CONFLICT(peer_url) DO UPDATE SET
         device_id = excluded.device_id,
         device_name = excluded.device_name,
         last_seen_at = excluded.last_seen_at,
         last_block_index = excluded.last_block_index,
         last_error = NULL,
         status = 'online'`
    ).run(safeOrigin, hello.device_id, hello.device_name, nowIso(), peerHeadIndex);

    return { ok: true, peer_url: safeOrigin, pulled, pushed };
  } catch (err) {
    const msg = err instanceof Error ? err.message : 'Unreachable';
    db.prepare(
      `UPDATE p2p_peers SET status = 'offline', last_error = ? WHERE peer_url = ?`
    ).run(msg, safeOrigin);
    return { ok: false, peer_url: safeOrigin, pulled: 0, pushed: 0, error: msg };
  }
}

export async function pullFullDatabaseFromPeer(peerUrl: string): Promise<{
  ok: boolean;
  tablesImported: number;
  blocksImported: number;
}> {
  const safeOrigin = validatePeerUrl(peerUrl);
  const res = await signedPeerFetch(safeOrigin, 'GET', '/api/p2p/peer/snapshot', undefined, 30000);
  if (!res.ok) {
    const text = await res.text().catch(() => '');
    throw new Error(`Peer snapshot download failed (HTTP ${res.status}): ${text.slice(0, 180)}`);
  }
  const snapshot = (await res.json()) as {
    network_id: string;
    origin_device_id: string;
    origin_device_name: string;
    head: { block_index: number };
    tables: Record<string, Array<Record<string, unknown>>>;
    blocks: RawLedgerBlock[];
  };
  const imported = importFullMeshSnapshot(snapshot);
  recordDiscoveredPeer(safeOrigin, snapshot.origin_device_id, snapshot.origin_device_name, 'manual');
  getDb()
    .prepare(`UPDATE p2p_peers SET last_block_index = ?, status = 'online', last_error = NULL, last_seen_at = ? WHERE peer_url = ?`)
    .run(snapshot.head?.block_index ?? 0, nowIso(), safeOrigin);
  return { ok: true, ...imported };
}

export async function broadcastBlocksToPeers(blockIndices: number[]) {
  if (blockIndices.length === 0) return;
  const db = getDb();
  const cfg = getP2PConfig(db);
  if (!cfg.node_enabled) return;

  const placeholders = blockIndices.map(() => '?').join(', ');
  const blocks = db
    .prepare(
      `SELECT block_index, tx_id, prev_hash, block_hash, origin_device_id, entity_type, entity_id, operation, payload, signature, created_at
       FROM ledger_blocks WHERE block_index IN (${placeholders}) ORDER BY block_index ASC`
    )
    .all(...blockIndices) as unknown as RawLedgerBlock[];

  if (blocks.length === 0) return;

  const peers = listPeers();
  await Promise.allSettled(
    peers.map(async (peer) => {
      try {
        const res = await signedPeerFetch(peer.peer_url, 'POST', '/api/p2p/peer/push', { blocks }, 5000);
        if (res.ok) {
          db.prepare(
            `UPDATE p2p_peers SET status = 'online', last_error = NULL, last_seen_at = ? WHERE peer_url = ?`
          ).run(nowIso(), peer.peer_url);
        } else if (res.status === 401) {
          db.prepare(
            `UPDATE p2p_peers SET status = 'unauthorized', last_error = 'Network key mismatch' WHERE peer_url = ?`
          ).run(peer.peer_url);
        }
      } catch (err) {
        db.prepare(
          `UPDATE p2p_peers SET status = 'offline', last_error = ? WHERE peer_url = ?`
        ).run(err instanceof Error ? err.message : 'Offline', peer.peer_url);
      }
    })
  );
}

export async function syncAllPeers() {
  const peers = listPeers();
  const results = [];
  for (const p of peers) {
    results.push(await syncWithPeer(p.peer_url));
  }
  return results;
}

export function getP2PStatus(): P2PNodeStatus {
  const db = getDb();
  const cfg = getP2PConfig(db);
  const device = getLocalDeviceInfo();
  const head = getChainHead(db);
  const peers = listPeers();
  return {
    node_enabled: cfg.node_enabled === 1,
    lan_discovery_enabled: cfg.lan_discovery_enabled === 1,
    lan_discovery_active: lanDiscoveryActive,
    network_id: cfg.network_id,
    device_id: device.deviceId,
    device_name: device.deviceName,
    port: localHttpPort,
    lan_urls: getLanUrls(localHttpPort),
    chain_height: head.block_index,
    head_hash: head.block_hash,
    peers_total: peers.length,
    peers_online: peers.filter((p) => p.status === 'online').length,
    last_verification: verifyLedgerChain(),
  };
}

export function initializeP2PNode(httpPort: number) {
  localHttpPort = httpPort;

  if (!hooksRegistered) {
    hooksRegistered = true;
    setLedgerHooks(
      (db, events) => appendLedgerBlocksForEvents(db, events),
      (blockIndices, events) => {
        emitUiEvent('ledger:updated', {
          block_indices: blockIndices,
          entity_type: events[0]?.entityType ?? 'record',
          operation: events[0]?.operation ?? 'update',
          remote: false,
          at: nowIso(),
        });
        setImmediate(() => {
          broadcastBlocksToPeers(blockIndices).catch(() => {});
        });
      }
    );
  }

  // Zero-config LAN UDP broadcast auto-discovery (safely skipped in cloud sandboxes)
  try {
    if (!lanSocket) {
      const socket = dgram.createSocket({ type: 'udp4', reuseAddr: true });
      socket.on('error', () => {
        lanDiscoveryActive = false;
      });
      socket.on('message', (msg, rinfo) => {
        try {
          const cfg = getP2PConfig();
          if (!cfg.node_enabled || !cfg.lan_discovery_enabled) return;
          const beacon = JSON.parse(msg.toString('utf8')) as {
            app?: string;
            network_id?: string;
            device_id?: string;
            device_name?: string;
            port?: number;
          };
          if (beacon.app !== 'mizan-erp' || beacon.network_id !== cfg.network_id) return;
          const localDevice = getLocalDeviceInfo();
          if (beacon.device_id === localDevice.deviceId) return;
          const peerPort = Number(beacon.port) || 38421;
          const peerUrl = `http://${rinfo.address}:${peerPort}`;
          recordDiscoveredPeer(peerUrl, beacon.device_id || null, beacon.device_name || null, 'lan_discovery');
        } catch {
          // ignore malformed LAN packets
        }
      });
      socket.bind(LAN_DISCOVERY_PORT, () => {
        try {
          socket.setBroadcast(true);
          lanDiscoveryActive = true;
        } catch {
          lanDiscoveryActive = false;
        }
      });
      lanSocket = socket;

      lanBeaconTimer = setInterval(() => {
        try {
          const cfg = getP2PConfig();
          if (!cfg.node_enabled || !cfg.lan_discovery_enabled || !lanDiscoveryActive) return;
          const dev = getLocalDeviceInfo();
          const packet = Buffer.from(
            JSON.stringify({
              app: 'mizan-erp',
              network_id: cfg.network_id,
              device_id: dev.deviceId,
              device_name: dev.deviceName,
              port: localHttpPort,
            })
          );
          socket.send(packet, 0, packet.length, LAN_DISCOVERY_PORT, '255.255.255.255');
        } catch {
          // ignore broadcast failure
        }
      }, 10_000);
      lanBeaconTimer.unref?.();
    }
  } catch {
    lanDiscoveryActive = false;
  }

  // Real background peer catch-up loop (only acts when peers actually exist)
  if (!peerSyncLoopTimer) {
    peerSyncLoopTimer = setInterval(() => {
      try {
        const cfg = getP2PConfig();
        if (!cfg.node_enabled) return;
        const peers = listPeers();
        if (peers.length > 0) {
          syncAllPeers().catch(() => {});
        }
      } catch {
        // ignore transient loop failure
      }
    }, 30_000);
    peerSyncLoopTimer.unref?.();
  }
}

export function stopP2PNode() {
  if (lanBeaconTimer) {
    clearInterval(lanBeaconTimer);
    lanBeaconTimer = null;
  }
  if (peerSyncLoopTimer) {
    clearInterval(peerSyncLoopTimer);
    peerSyncLoopTimer = null;
  }
  if (lanSocket) {
    try {
      lanSocket.close();
    } catch {
      // ignore
    }
    lanSocket = null;
    lanDiscoveryActive = false;
  }
}
