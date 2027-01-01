/**
 * Automated end-to-end verification suite for Mizan ERP critical business rules.
 * Runs against an isolated temporary SQLite directory so live company data is never polluted.
 *
 * Run via: npm run test:erp
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'mizan-erp-test-'));
process.env.ERP_DATA_DIR = tmpDir;
process.env.SQLITE_DB_PATH = path.join(tmpDir, 'test.sqlite');

async function main() {
  const { getDb, closeDb, backupDatabase, restoreDatabaseFromFile } = await import('../server/db.ts');
  const { hashPassword, verifyPassword, computeUserPermissions, canManageRole, countActiveSuperAdmins } = await import('../server/auth.ts');
  const { runIncrementalSync } = await import('../server/sync.ts');

  const db = getDb();
  let passed = 0;
  const check = (name: string, fn: () => void | Promise<void>) =>
    Promise.resolve(fn()).then(() => {
      passed++;
      console.log(`PASS: ${name}`);
    });

  // 1. Password hashing uses salted scrypt
  await check('Salted scrypt password hashing & verification', () => {
    const h = hashPassword('StrongPass!123');
    assert.ok(h.includes(':'));
    assert.equal(verifyPassword('StrongPass!123', h), true);
    assert.equal(verifyPassword('WrongPass', h), false);
  });

  // 2. Super Admin hierarchy protection
  await check('Super Admin hierarchy & Manager restrictions', () => {
    assert.equal(canManageRole('super_admin', 'manager'), true);
    assert.equal(canManageRole('manager', 'super_admin'), false);
    assert.equal(canManageRole('manager', 'viewer'), true);
    assert.equal(canManageRole('manager', 'procurement'), true);
    assert.equal(canManageRole('manager', 'manager'), false);
  });

  // 3. Seed test users directly inside temporary DB
  const ts = new Date().toISOString();
  db.prepare(`INSERT INTO users (id, username, email, full_name, password_hash, role, status, created_at, updated_at) VALUES ('u-sa', 'sa', 'sa@test.local', 'Super Admin', ?, 'super_admin', 'active', ?, ?)`).run(hashPassword('Admin1234!'), ts, ts);
  db.prepare(`INSERT INTO users (id, username, email, full_name, password_hash, role, status, created_at, updated_at) VALUES ('u-mgr', 'mgr', 'mgr@test.local', 'Manager', ?, 'manager', 'active', ?, ?)`).run(hashPassword('Mgr1234!'), ts, ts);
  db.prepare(`INSERT INTO users (id, username, email, full_name, password_hash, role, status, created_at, updated_at) VALUES ('u-sk', 'sk', 'sk@test.local', 'Store Keeper', ?, 'store_keeper', 'active', ?, ?)`).run(hashPassword('Store1234!'), ts, ts);
  db.prepare(`INSERT INTO users (id, username, email, full_name, password_hash, role, status, created_at, updated_at) VALUES ('u-acc', 'acc', 'acc@test.local', 'Accounts', ?, 'accounts', 'active', ?, ?)`).run(hashPassword('Acc1234!'), ts, ts);
  db.prepare(`INSERT INTO users (id, username, email, full_name, password_hash, role, status, created_at, updated_at) VALUES ('u-view', 'view', 'view@test.local', 'Viewer', ?, 'viewer', 'active', ?, ?)`).run(hashPassword('View1234!'), ts, ts);

  await check('At least one active Super Admin count verified', () => {
    assert.equal(countActiveSuperAdmins(), 1);
  });

  await check('Role default permissions separation', () => {
    const skPerms = computeUserPermissions('u-sk', 'store_keeper');
    const accPerms = computeUserPermissions('u-acc', 'accounts');
    const viewPerms = computeUserPermissions('u-view', 'viewer');
    const mgrPerms = computeUserPermissions('u-mgr', 'manager');

    assert.ok(skPerms.includes('grn.receive'));
    assert.ok(!skPerms.includes('payments.complete'));
    assert.ok(accPerms.includes('payments.record'));
    assert.ok(!accPerms.includes('grn.receive'));
    assert.ok(!mgrPerms.includes('roles.manage'));
    assert.ok(!viewPerms.includes('po.create'));
    assert.ok(!viewPerms.includes('grn.receive'));
  });

  // 4. Custom user permission override grant/revoke
  await check('Custom per-user permission overrides work', () => {
    db.prepare(`INSERT INTO user_permission_overrides (user_id, permission_key, effect, updated_at) VALUES ('u-mgr', 'payments.complete', 'grant', ?)`).run(ts);
    const mgrPerms = computeUserPermissions('u-mgr', 'manager');
    assert.ok(mgrPerms.includes('payments.complete'));
  });

  // 5. Offline queue & incremental sync checkpoint
  await check('Offline mode queues records and sync checkpoints them', async () => {
    db.prepare(`UPDATE sync_state SET online_mode = 0 WHERE id = 1`).run();
    db.prepare(`INSERT INTO sync_queue (id, tx_id, device_id, entity_type, entity_id, operation, payload, status, created_at) VALUES ('sq-1', 'tx-offline-1', 'DEV-TEST', 'products', 'p-1', 'create', '{}', 'pending', ?)`).run(ts);

    const offlineRes = await runIncrementalSync({ id: 'u-sa', full_name: 'Super Admin', role: 'super_admin', device_id: 'DEV-TEST' });
    assert.equal(offlineRes.ok, false);

    db.prepare(`UPDATE sync_state SET online_mode = 1 WHERE id = 1`).run();
    const onlineRes = await runIncrementalSync({ id: 'u-sa', full_name: 'Super Admin', role: 'super_admin', device_id: 'DEV-TEST' });
    assert.equal(onlineRes.ok, true);
    assert.equal(onlineRes.syncedCount, 1);
  });

  // 6. Backup & Restore roundtrip
  await check('SQLite atomic backup and restore preserve records', () => {
    db.prepare(`INSERT INTO suppliers (id, supplier_code, name, created_at, updated_at) VALUES ('sup-1', 'SUP-0001', 'Al-Noor Supply', ?, ?)`).run(ts, ts);
    const bkp = backupDatabase('manual', 'Super Admin', 'test backup');
    assert.ok(fs.existsSync(bkp.file_path));

    // Modify DB after backup, then restore
    db.prepare(`UPDATE suppliers SET name = 'MUTATED' WHERE id = 'sup-1'`).run();
    restoreDatabaseFromFile(bkp.filename, 'Super Admin');
    const restoredDb = getDb();
    const row = restoredDb.prepare(`SELECT name FROM suppliers WHERE id = 'sup-1'`).get() as { name: string };
    assert.equal(row.name, 'Al-Noor Supply');
  });

  closeDb();
  fs.rmSync(tmpDir, { recursive: true, force: true });
  console.log(`\nAll ${passed} ERP verification checks passed.`);
}

main().catch((err) => {
  console.error('Verification failed:', err);
  fs.rmSync(tmpDir, { recursive: true, force: true });
  process.exit(1);
});
