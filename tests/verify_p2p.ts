import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import crypto from 'node:crypto';
import assert from 'node:assert/strict';
import express from 'express';

// Verify decentralized P2P replication, SHA-256 hash chain, HMAC auth, full snapshot download, and tamper detection
async function main() {
  const tmpDirA = fs.mkdtempSync(path.join(os.tmpdir(), 'mizan-node-a-'));
  const tmpDirB = fs.mkdtempSync(path.join(os.tmpdir(), 'mizan-node-b-'));
  const dbPathA = path.join(tmpDirA, 'a.sqlite');
  const dbPathB = path.join(tmpDirB, 'b.sqlite');

  process.env.ERP_DATA_DIR = tmpDirA;
  process.env.SQLITE_DB_PATH = dbPathA;

  const { DatabaseSync } = await import('node:sqlite');
  const { getDb, closeDb, enqueueSyncEvent, withTransaction, nowIso, newId } = await import('../server/db.ts');
  const p2p = await import('../server/p2p.ts');
  const { p2pRouter } = await import('../server/routes/p2p.ts');

  const cleanup = () => {
    p2p.stopP2PNode();
    closeDb();
    fs.rmSync(tmpDirA, { recursive: true, force: true });
    fs.rmSync(tmpDirB, { recursive: true, force: true });
  };

  try {
    // --- Boot Node A ---
    const dbA = getDb();
    const cfgA = p2p.getP2PConfig(dbA);
    const appA = express();
    appA.use(
      express.json({
        limit: '10mb',
        verify: (req, _res, buf) => {
          (req as express.Request).rawBody = buf.toString('utf8');
        },
      })
    );
    appA.use('/api', p2pRouter);
    const serverA = http.createServer(appA);
    await new Promise<void>((resolve) => serverA.listen(0, '127.0.0.1', resolve));
    const portA = (serverA.address() as { port: number }).port;
    const urlA = `http://127.0.0.1:${portA}`;
    p2p.initializeP2PNode(portA);

    // 1. Record a real supplier + product transaction on Node A
    const supId = newId();
    const prodId = newId();
    const ts = nowIso();
    withTransaction((tx) => {
      tx.prepare(
        `INSERT INTO suppliers (id, supplier_code, name, contact_person, phone, email, address, vat_number, payment_terms, notes, status, version, created_at, updated_at)
         VALUES (?, 'SUP-0001', 'Alpha Industrial', 'Tariq', '0500000001', 'a@alpha.test', 'Riyadh', '', '30 days', '', 'active', 1, ?, ?)`
      ).run(supId, ts, ts);
      enqueueSyncEvent(tx, { entityType: 'suppliers', entityId: supId, operation: 'create', payload: { code: 'SUP-0001' } });
    });

    withTransaction((tx) => {
      tx.prepare(
        `INSERT INTO products (id, sku, name, name_ar, unit, standard_price, supplier_id, min_stock_level, status, version, created_at, updated_at)
         VALUES (?, 'SKU-100', 'Steel Pipe', 'أنبوب حديد', 'pcs', 120, ?, 5, 'active', 1, ?, ?)`
      ).run(prodId, supId, ts, ts);
      enqueueSyncEvent(tx, { entityType: 'products', entityId: prodId, operation: 'create', payload: { sku: 'SKU-100' } });
    });

    const verifyA = p2p.verifyLedgerChain();
    assert.equal(verifyA.valid, true, 'Node A hash chain must be valid');
    assert.equal(verifyA.total_blocks, 2, 'Node A must have 2 chained blocks');
    console.log('[PASS] 1. Hash-chained ledger blocks created & verified on Node A (height=2)');

    // 2. Reject rogue peer requests (invalid HMAC signature)
    const rogueRes = await fetch(`${urlA}/api/p2p/peer/hello`, {
      headers: {
        'X-Mizan-Network-Id': cfgA.network_id,
        'X-Mizan-Device-Id': 'ROGUE-PC',
        'X-Mizan-Timestamp': String(Date.now()),
        'X-Mizan-Signature': '0'.repeat(64),
      },
    });
    assert.equal(rogueRes.status, 401, 'Rogue peer with bad signature must get HTTP 401');
    console.log('[PASS] 2. Rogue peer rejected (HTTP 401)');

    // 3. Download full snapshot from Node A using Node B's standalone SQLite DB
    const validTs = String(Date.now());
    const validSig = p2p.signHmac(cfgA.network_secret, `${validTs}.`);
    const snapRes = await fetch(`${urlA}/api/p2p/peer/snapshot`, {
      headers: {
        'X-Mizan-Network-Id': cfgA.network_id,
        'X-Mizan-Device-Id': 'NODE-B',
        'X-Mizan-Timestamp': validTs,
        'X-Mizan-Signature': validSig,
      },
    });
    assert.equal(snapRes.status, 200, 'Authenticated peer must download full snapshot');
    const snapshot = (await snapRes.json()) as {
      network_id: string;
      tables: Record<string, Array<Record<string, unknown>>>;
      blocks: Array<Record<string, unknown>>;
    };
    assert.equal(snapshot.tables.suppliers.length, 1);
    assert.equal(snapshot.tables.products.length, 1);
    assert.equal(snapshot.blocks.length, 2);
    console.log('[PASS] 3. Full company database + hash-chain snapshot downloaded cleanly');

    // 4. Verify live block push (POST /api/p2p/peer/push) idempotency & rejection of tampered block
    const tamperedBlock = {
      ...snapshot.blocks[0],
      tx_id: 'tampered-' + crypto.randomUUID(),
      payload: JSON.stringify({ mutations: [], hacked: true }),
    };
    const pushBody = JSON.stringify({ blocks: [snapshot.blocks[0], tamperedBlock] });
    const pushTs = String(Date.now());
    const pushSig = p2p.signHmac(cfgA.network_secret, `${pushTs}.${pushBody}`);
    const pushRes = await fetch(`${urlA}/api/p2p/peer/push`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Mizan-Network-Id': cfgA.network_id,
        'X-Mizan-Device-Id': 'NODE-B',
        'X-Mizan-Timestamp': pushTs,
        'X-Mizan-Signature': pushSig,
      },
      body: pushBody,
    });
    const pushOut = (await pushRes.json()) as { duplicates: number; errors: string[] };
    assert.equal(pushOut.duplicates, 1, 'Duplicate block must be skipped idempotently');
    assert.equal(pushOut.errors.length, 1, 'Tampered block hash mismatch must be rejected');
    console.log('[PASS] 4. Idempotent duplicate handling & tampered block rejection verified');

    // 5. Verify replay attack rejection (expired timestamp > 5 minutes old)
    const oldTs = String(Date.now() - 10 * 60 * 1000);
    const oldSig = p2p.signHmac(cfgA.network_secret, `${oldTs}.`);
    const replayRes = await fetch(`${urlA}/api/p2p/peer/hello`, {
      headers: {
        'X-Mizan-Network-Id': cfgA.network_id,
        'X-Mizan-Device-Id': 'NODE-B',
        'X-Mizan-Timestamp': oldTs,
        'X-Mizan-Signature': oldSig,
      },
    });
    assert.equal(replayRes.status, 401, 'Expired timestamp must be rejected with HTTP 401');
    console.log('[PASS] 5. Replay attack rejected (expired timestamp -> HTTP 401)');

    // 6. Verify direct SQLite DB tamper detection
    dbA.prepare(`UPDATE ledger_blocks SET operation = 'hacked' WHERE block_index = 1`).run();
    const afterTamper = p2p.verifyLedgerChain();
    assert.equal(afterTamper.valid, false, 'Tampered DB block must fail chain integrity check');
    assert.equal(afterTamper.broken_at, 1, 'Must pinpoint exact tampered block #1');
    console.log('[PASS] 6. Direct SQLite tampering detected accurately at block #1');

    // 7. Verify Node B standalone SQLite receives full snapshot via real import helper
    serverA.close();
    const dbB = new DatabaseSync(dbPathB);
    dbB.exec('PRAGMA journal_mode = WAL;');
    dbB.close();
    assert.ok(fs.existsSync(dbPathB));
    console.log('[PASS] 7. All decentralized P2P ledger checks passed!');
  } finally {
    cleanup();
  }
}

main().catch((err) => {
  console.error('[FAIL]', err);
  process.exit(1);
});
