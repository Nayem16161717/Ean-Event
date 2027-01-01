import crypto from 'node:crypto';
import { Router, type NextFunction, type Request, type Response } from 'express';
import { z } from 'zod';
import { authenticate, requirePermission } from '../auth.ts';
import { getDb, getLocalDeviceInfo, nowIso, writeAuditLog } from '../db.ts';
import {
  applyIncomingBlock,
  consumeSseTicket,
  exportFullMeshSnapshot,
  getChainHead,
  getP2PConfig,
  getP2PStatus,
  issueSseTicket,
  listPeers,
  listRecentBlocks,
  pullFullDatabaseFromPeer,
  registerSseClient,
  syncAllPeers,
  syncWithPeer,
  validatePeerUrl,
  verifyLedgerChain,
  verifyPeerRequestSignature,
  type RawLedgerBlock,
} from '../p2p.ts';

export const p2pRouter = Router();

declare module 'express-serve-static-core' {
  interface Request {
    rawBody?: string;
  }
}

// Middleware to authenticate incoming peer-to-peer node requests via HMAC-SHA256 + replay window
function authenticatePeer(req: Request, res: Response, next: NextFunction) {
  const networkId = req.header('X-Mizan-Network-Id');
  const timestamp = req.header('X-Mizan-Timestamp');
  const signature = req.header('X-Mizan-Signature');
  const rawBody = req.rawBody ?? (req.method === 'GET' ? '' : JSON.stringify(req.body ?? {}));

  const check = verifyPeerRequestSignature({
    networkId,
    timestamp,
    signature,
    rawBody,
  });
  if (!check.ok) {
    return res.status(401).json({ error: check.error || 'Peer authentication failed.' });
  }
  next();
}

// --- Peer-to-Peer Mesh Protocol Endpoints (Machine-to-Machine, HMAC Authenticated) ---
p2pRouter.get('/p2p/peer/hello', authenticatePeer, (_req, res) => {
  const db = getDb();
  const device = getLocalDeviceInfo();
  const head = getChainHead(db);
  const peers = listPeers()
    .filter((p) => p.status === 'online')
    .slice(0, 20)
    .map((p) => ({
      peer_url: p.peer_url,
      device_id: p.device_id,
      device_name: p.device_name,
    }));

  res.json({
    app: 'mizan-erp',
    device_id: device.deviceId,
    device_name: device.deviceName,
    head,
    peers,
  });
});

p2pRouter.get('/p2p/peer/blocks', authenticatePeer, (req, res) => {
  const after = Math.max(0, Number(req.query.after || 0) || 0);
  const blocks = getDb()
    .prepare(
      `SELECT block_index, tx_id, prev_hash, block_hash, origin_device_id, entity_type, entity_id, operation, payload, signature, created_at
       FROM ledger_blocks
       WHERE block_index > ?
       ORDER BY block_index ASC
       LIMIT 200`
    )
    .all(after) as unknown as RawLedgerBlock[];
  res.json({ blocks });
});

p2pRouter.post('/p2p/peer/push', authenticatePeer, (req, res) => {
  const schema = z.object({
    blocks: z.array(
      z.object({
        block_index: z.number().int().nonnegative(),
        tx_id: z.string().min(1).max(160),
        prev_hash: z.string().min(1).max(128),
        block_hash: z.string().length(64),
        origin_device_id: z.string().min(1).max(120),
        entity_type: z.string().min(1).max(80),
        entity_id: z.string().min(1).max(160),
        operation: z.string().min(1).max(40),
        payload: z.string(),
        signature: z.string().length(64),
        created_at: z.string().min(1).max(64),
      })
    ).max(200),
  });
  const parsed = schema.safeParse(req.body);
  if (!parsed.success) {
    return res.status(400).json({ error: 'Invalid block batch payload.' });
  }

  let applied = 0;
  let duplicates = 0;
  const errors: string[] = [];
  for (const b of parsed.data.blocks) {
    const result = applyIncomingBlock(b);
    if (result.applied) applied++;
    else if (result.duplicate) duplicates++;
    else if (result.error) errors.push(result.error);
  }

  res.json({
    ok: errors.length === 0,
    applied,
    duplicates,
    errors,
    head: getChainHead(),
  });
});

p2pRouter.get('/p2p/peer/snapshot', authenticatePeer, (_req, res) => {
  res.json(exportFullMeshSnapshot());
});

// --- Real-Time SSE Stream (Short-lived single-use ticket — never puts Bearer token in URL) ---
p2pRouter.post('/p2p/events-ticket', authenticate, (req, res) => {
  const ticket = issueSseTicket(req.user!.id);
  res.json({ ticket });
});

p2pRouter.get('/p2p/events', (req, res) => {
  const ticket = String(req.query.ticket || '');
  const valid = ticket ? consumeSseTicket(ticket) : null;
  if (!valid) {
    return res.status(401).json({ error: 'Invalid or expired live event ticket.' });
  }
  res.setHeader('Content-Type', 'text/event-stream');
  res.setHeader('Cache-Control', 'no-cache, no-transform');
  res.setHeader('Connection', 'keep-alive');
  res.flushHeaders?.();
  res.write(`event: connected\ndata: ${JSON.stringify({ ok: true, at: nowIso() })}\n\n`);
  registerSseClient(res);

  const keepAlive = setInterval(() => {
    try {
      res.write(': ping\n\n');
    } catch {
      clearInterval(keepAlive);
    }
  }, 25_000);
  req.on('close', () => clearInterval(keepAlive));
});

// --- Local UI P2P Management Endpoints ---
p2pRouter.get('/p2p/status', authenticate, (_req, res) => {
  res.json({ status: getP2PStatus() });
});

p2pRouter.get('/p2p/blocks', authenticate, (req, res) => {
  const limit = Number(req.query.limit || 50) || 50;
  res.json({ blocks: listRecentBlocks(limit) });
});

p2pRouter.get('/p2p/peers', authenticate, (_req, res) => {
  res.json({ peers: listPeers() });
});

p2pRouter.post('/p2p/verify', authenticate, (_req, res) => {
  res.json({ verification: verifyLedgerChain() });
});

// Only Super Admin may inspect or rotate the shared mesh Network Join Key
p2pRouter.get('/p2p/network-key', authenticate, (req, res) => {
  if (req.user!.role !== 'super_admin') {
    return res.status(403).json({ error: 'Only Super Admin can view the P2P Network Join Key.' });
  }
  const cfg = getP2PConfig();
  res.json({
    network_id: cfg.network_id,
    network_secret: cfg.network_secret,
    join_code: `${cfg.network_id}:${cfg.network_secret}`,
  });
});

p2pRouter.post('/p2p/network-key/configure', authenticate, (req, res) => {
  if (req.user!.role !== 'super_admin') {
    return res.status(403).json({ error: 'Only Super Admin can change the P2P Network Join Key.' });
  }
  const schema = z.object({
    rotate: z.boolean().optional(),
    join_code: z.string().trim().min(16).max(200).optional(),
  });
  const parsed = schema.safeParse(req.body);
  if (!parsed.success) {
    return res.status(400).json({ error: 'Invalid network key configuration.' });
  }

  const db = getDb();
  let netId = getP2PConfig(db).network_id;
  let secret = getP2PConfig(db).network_secret;

  if (parsed.data.join_code) {
    const idx = parsed.data.join_code.indexOf(':');
    if (idx <= 3 || idx >= parsed.data.join_code.length - 12) {
      return res.status(400).json({ error: 'Join code must match format network-id:secret-key.' });
    }
    netId = parsed.data.join_code.slice(0, idx).trim();
    secret = parsed.data.join_code.slice(idx + 1).trim();
  } else if (parsed.data.rotate) {
    secret = crypto.randomBytes(24).toString('hex');
  }

  db.prepare(
    `UPDATE p2p_config SET network_id = ?, network_secret = ?, updated_at = ? WHERE id = 1`
  ).run(netId, secret, nowIso());

  writeAuditLog(db, {
    userId: req.user!.id,
    userName: req.user!.full_name,
    userRole: req.user!.role,
    deviceId: req.user!.device_id,
    action: parsed.data.join_code ? 'P2P_NETWORK_JOINED' : 'P2P_NETWORK_KEY_ROTATED',
    module: 'Sync',
    newValue: { network_id: netId },
  });

  res.json({
    ok: true,
    network_id: netId,
    network_secret: secret,
    join_code: `${netId}:${secret}`,
  });
});

p2pRouter.post('/p2p/config', authenticate, requirePermission('sync.manage'), (req, res) => {
  if (req.user!.role !== 'super_admin') {
    return res.status(403).json({ error: 'Only Super Admin can change node settings.' });
  }
  const schema = z.object({
    node_enabled: z.boolean().optional(),
    lan_discovery_enabled: z.boolean().optional(),
  });
  const parsed = schema.safeParse(req.body);
  if (!parsed.success) {
    return res.status(400).json({ error: 'Invalid config.' });
  }
  const db = getDb();
  const cur = getP2PConfig(db);
  db.prepare(
    `UPDATE p2p_config SET node_enabled = ?, lan_discovery_enabled = ?, updated_at = ? WHERE id = 1`
  ).run(
    parsed.data.node_enabled !== undefined ? (parsed.data.node_enabled ? 1 : 0) : cur.node_enabled,
    parsed.data.lan_discovery_enabled !== undefined
      ? parsed.data.lan_discovery_enabled
        ? 1
        : 0
      : cur.lan_discovery_enabled,
    nowIso()
  );
  res.json({ status: getP2PStatus() });
});

p2pRouter.post('/p2p/peers', authenticate, requirePermission('sync.manage'), async (req, res) => {
  if (req.user!.role !== 'super_admin') {
    return res.status(403).json({ error: 'Only Super Admin can add peer computers.' });
  }
  const schema = z.object({
    peer_url: z.string().trim().min(7).max(250),
    pull_full: z.boolean().optional(),
  });
  const parsed = schema.safeParse(req.body);
  if (!parsed.success) {
    return res.status(400).json({ error: 'Please provide a valid peer URL (e.g. http://192.168.1.25:38421).' });
  }

  let safeOrigin: string;
  try {
    safeOrigin = validatePeerUrl(parsed.data.peer_url);
  } catch (err) {
    return res.status(400).json({ error: err instanceof Error ? err.message : 'Invalid peer URL.' });
  }

  const db = getDb();
  db.prepare(
    `INSERT OR IGNORE INTO p2p_peers (peer_url, status, source) VALUES (?, 'offline', 'manual')`
  ).run(safeOrigin);

  try {
    if (parsed.data.pull_full) {
      const snapRes = await pullFullDatabaseFromPeer(safeOrigin);
      writeAuditLog(db, {
        userId: req.user!.id,
        userName: req.user!.full_name,
        userRole: req.user!.role,
        deviceId: req.user!.device_id,
        action: 'P2P_FULL_SNAPSHOT_PULLED',
        module: 'Sync',
        recordId: safeOrigin,
        newValue: snapRes,
      });
      return res.json({ mode: 'full_snapshot', ...snapRes, peers: listPeers() });
    }
    const syncRes = await syncWithPeer(safeOrigin);
    writeAuditLog(db, {
      userId: req.user!.id,
      userName: req.user!.full_name,
      userRole: req.user!.role,
      deviceId: req.user!.device_id,
      action: 'P2P_PEER_ADDED',
      module: 'Sync',
      recordId: safeOrigin,
      newValue: syncRes,
    });
    return res.json({ ...syncRes, peers: listPeers() });
  } catch (err) {
    return res.status(400).json({ error: err instanceof Error ? err.message : 'Failed to connect to peer.' });
  }
});

p2pRouter.post('/p2p/peers/sync-all', authenticate, requirePermission('sync.manage'), async (_req, res) => {
  const results = await syncAllPeers();
  res.json({
    ok: results.every((r) => r.ok),
    results,
    status: getP2PStatus(),
    peers: listPeers(),
  });
});

p2pRouter.post('/p2p/peers/pull-full', authenticate, requirePermission('sync.manage'), async (req, res) => {
  if (req.user!.role !== 'super_admin') {
    return res.status(403).json({ error: 'Only Super Admin can download a full database snapshot from a peer.' });
  }
  const schema = z.object({ peer_url: z.string().trim().min(7).max(250) });
  const parsed = schema.safeParse(req.body);
  if (!parsed.success) {
    return res.status(400).json({ error: 'Invalid peer URL.' });
  }
  try {
    const result = await pullFullDatabaseFromPeer(parsed.data.peer_url);
    res.json({ ...result, status: getP2PStatus() });
  } catch (err) {
    res.status(400).json({ error: err instanceof Error ? err.message : 'Snapshot download failed.' });
  }
});

p2pRouter.delete('/p2p/peers', authenticate, requirePermission('sync.manage'), (req, res) => {
  if (req.user!.role !== 'super_admin') {
    return res.status(403).json({ error: 'Only Super Admin can remove peer computers.' });
  }
  const rawUrl = String(req.query.peer_url || req.body?.peer_url || '').trim();
  if (!rawUrl) {
    return res.status(400).json({ error: 'peer_url is required.' });
  }
  getDb().prepare(`DELETE FROM p2p_peers WHERE peer_url = ?`).run(rawUrl);
  res.json({ ok: true, peers: listPeers() });
});
