import { Router } from 'express';
import { z } from 'zod';
import {
  checkAndNotifyLowStock,
  createNotification,
  enqueueSyncEvent,
  ensureInventoryRow,
  getDb,
  newId,
  nextSequenceNumber,
  nowIso,
  withTransaction,
  writeAuditLog,
} from '../db.ts';
import { authenticate, hasPermission, requirePermission } from '../auth.ts';

export const erpRouter = Router();

// --- Dashboard Summary (Role-Aware) ---
erpRouter.get('/dashboard', authenticate, (_req, res) => {
  const db = getDb();
  const totalProducts = (db.prepare(`SELECT COUNT(*) AS cnt FROM products WHERE status = 'active'`).get() as { cnt: number }).cnt;
  const totalSuppliers = (db.prepare(`SELECT COUNT(*) AS cnt FROM suppliers WHERE status = 'active'`).get() as { cnt: number }).cnt;
  const totalStockValue = (
    db
      .prepare(
        `SELECT COALESCE(SUM(ib.available_stock * p.standard_price), 0) AS val
         FROM inventory_balances ib JOIN products p ON p.id = ib.product_id`
      )
      .get() as { val: number }
  ).val;
  const lowStockCount = (
    db
      .prepare(
        `SELECT COUNT(*) AS cnt
         FROM products p
         LEFT JOIN (SELECT product_id, SUM(available_stock) AS qty FROM inventory_balances GROUP BY product_id) b ON b.product_id = p.id
         WHERE p.status = 'active' AND p.min_stock_level > 0 AND COALESCE(b.qty, 0) <= p.min_stock_level`
      )
      .get() as { cnt: number }
  ).cnt;

  const poCounts = db
    .prepare(
      `SELECT status, COUNT(*) AS cnt, COALESCE(SUM(total_amount), 0) AS total
       FROM purchase_orders GROUP BY status`
    )
    .all() as Array<{ status: string; cnt: number; total: number }>;

  const poSummary = {
    total: 0,
    draft: 0,
    submitted: 0,
    approved: 0,
    partially_received: 0,
    fully_received: 0,
    closed: 0,
    total_value: 0,
  };
  for (const r of poCounts) {
    poSummary.total += r.cnt;
    if (r.status !== 'cancelled' && r.status !== 'rejected') {
      poSummary.total_value += r.total;
    }
    if (r.status in poSummary) {
      (poSummary as Record<string, number>)[r.status] = r.cnt;
    }
  }

  const totalPaid = (
    db.prepare(`SELECT COALESCE(SUM(amount), 0) AS val FROM payments WHERE payment_status = 'completed'`).get() as {
      val: number;
    }
  ).val;
  const pendingPaymentsCount = (
    db
      .prepare(`SELECT COUNT(*) AS cnt FROM payments WHERE payment_status = 'draft' AND approval_status != 'rejected'`)
      .get() as { cnt: number }
  ).cnt;
  const committedPoValue = (
    db
      .prepare(
        `SELECT COALESCE(SUM(total_amount), 0) AS val FROM purchase_orders WHERE status IN ('approved','partially_received','fully_received','closed')`
      )
      .get() as { val: number }
  ).val;
  const outstandingPayments = Math.max(0, committedPoValue - totalPaid);

  const pendingIssueRequests = (
    db.prepare(`SELECT COUNT(*) AS cnt FROM stock_requests WHERE status IN ('pending','approved')`).get() as {
      cnt: number;
    }
  ).cnt;

  const grnCount = (
    db.prepare(`SELECT COUNT(*) AS cnt FROM goods_receipts WHERE status = 'confirmed'`).get() as { cnt: number }
  ).cnt;

  const recentPOs = db
    .prepare(
      `SELECT po.id, po.po_number, po.order_date, po.total_amount, po.status, s.name AS supplier_name
       FROM purchase_orders po JOIN suppliers s ON s.id = po.supplier_id
       ORDER BY po.created_at DESC LIMIT 6`
    )
    .all();

  const recentGRNs = db
    .prepare(
      `SELECT g.id, g.grn_number, g.received_date, g.status, po.po_number
       FROM goods_receipts g JOIN purchase_orders po ON po.id = g.po_id
       ORDER BY g.created_at DESC LIMIT 6`
    )
    .all();

  const lowStockItems = db
    .prepare(
      `SELECT p.id, p.sku, p.name, p.unit, p.min_stock_level, COALESCE(SUM(ib.available_stock), 0) AS available_stock
       FROM products p
       LEFT JOIN inventory_balances ib ON ib.product_id = p.id
       WHERE p.status = 'active' AND p.min_stock_level > 0
       GROUP BY p.id
       HAVING available_stock <= p.min_stock_level
       ORDER BY (available_stock - p.min_stock_level) ASC
       LIMIT 8`
    )
    .all();

  res.json({
    kpis: {
      total_products: totalProducts,
      total_suppliers: totalSuppliers,
      total_stock_value: totalStockValue,
      low_stock_count: lowStockCount,
      pending_orders: poSummary.approved + poSummary.partially_received,
      awaiting_approval: poSummary.submitted,
      total_po_value: committedPoValue,
      total_paid: totalPaid,
      outstanding_payments: outstandingPayments,
      pending_payments_count: pendingPaymentsCount,
      pending_issue_requests: pendingIssueRequests,
      confirmed_grn_count: grnCount,
    },
    po_status_breakdown: poCounts,
    recent_pos: recentPOs,
    recent_grns: recentGRNs,
    low_stock_items: lowStockItems,
  });
});

// --- Categories ---
erpRouter.get('/categories', authenticate, requirePermission('products.view'), (_req, res) => {
  const db = getDb();
  res.json({ categories: db.prepare(`SELECT * FROM product_categories ORDER BY name ASC`).all() });
});

erpRouter.post('/categories', authenticate, requirePermission('products.create'), (req, res) => {
  const schema = z.object({
    name: z.string().trim().min(2).max(100),
    name_ar: z.string().trim().max(100).optional().default(''),
    description: z.string().trim().max(300).optional().default(''),
  });
  const parsed = schema.safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ error: parsed.error.issues[0]?.message });
  try {
    const id = newId();
    const ts = nowIso();
    const db = getDb();
    db.prepare(
      `INSERT INTO product_categories (id, name, name_ar, description, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?)`
    ).run(id, parsed.data.name, parsed.data.name_ar, parsed.data.description, ts, ts);
    res.status(201).json({ id });
  } catch {
    res.status(409).json({ error: 'Category already exists.' });
  }
});

// --- Products ---
erpRouter.get('/products', authenticate, requirePermission('products.view'), (req, res) => {
  const db = getDb();
  const search = typeof req.query.search === 'string' ? req.query.search.trim().toLowerCase() : '';
  const status = typeof req.query.status === 'string' ? req.query.status.trim() : '';
  const clauses: string[] = [];
  const params: string[] = [];
  if (search) {
    clauses.push('(lower(p.sku) LIKE ? OR lower(p.name) LIKE ? OR lower(p.name_ar) LIKE ? OR lower(p.barcode) LIKE ?)');
    params.push(`%${search}%`, `%${search}%`, `%${search}%`, `%${search}%`);
  }
  if (status && status !== 'all') {
    clauses.push('p.status = ?');
    params.push(status);
  }
  const where = clauses.length > 0 ? `WHERE ${clauses.join(' AND ')}` : '';
  const products = db
    .prepare(
      `SELECT p.*,
              c.name AS category_name,
              s.name AS supplier_name,
              COALESCE((SELECT SUM(ib.available_stock) FROM inventory_balances ib WHERE ib.product_id = p.id), 0) AS available_stock
       FROM products p
       LEFT JOIN product_categories c ON c.id = p.category_id
       LEFT JOIN suppliers s ON s.id = p.supplier_id
       ${where}
       ORDER BY p.created_at DESC`
    )
    .all(...params);
  res.json({ products });
});

erpRouter.post('/products', authenticate, requirePermission('products.create'), (req, res) => {
  const schema = z.object({
    sku: z.string().trim().min(2).max(60),
    name: z.string().trim().min(2).max(160),
    name_ar: z.string().trim().max(160).optional().default(''),
    category_id: z.string().nullable().optional(),
    unit: z.string().trim().min(1).max(30).default('pcs'),
    standard_price: z.number().min(0),
    supplier_id: z.string().nullable().optional(),
    image_url: z.string().trim().max(500).optional().default(''),
    barcode: z.string().trim().max(80).optional().default(''),
    min_stock_level: z.number().min(0).default(0),
    opening_stock: z.number().min(0).optional().default(0),
    description: z.string().trim().max(500).optional().default(''),
  });
  const parsed = schema.safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ error: parsed.error.issues[0]?.message });
  if (parsed.data.image_url && !/^(https?:\/\/|\/api\/uploads\/)/.test(parsed.data.image_url)) {
    return res.status(400).json({ error: 'Invalid product image URL.' });
  }

  try {
    const id = newId();
    const ts = nowIso();
    const barcode = parsed.data.barcode || parsed.data.sku.toUpperCase();
    withTransaction((db) => {
      db.prepare(
        `INSERT INTO products (id, sku, name, name_ar, category_id, unit, standard_price, supplier_id, image_url, barcode, min_stock_level, status, description, version, device_id, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'active', ?, 1, ?, ?, ?)`
      ).run(
        id,
        parsed.data.sku.toUpperCase(),
        parsed.data.name,
        parsed.data.name_ar,
        parsed.data.category_id || null,
        parsed.data.unit,
        parsed.data.standard_price,
        parsed.data.supplier_id || null,
        parsed.data.image_url,
        barcode,
        parsed.data.min_stock_level,
        parsed.data.description,
        req.user!.device_id,
        ts,
        ts
      );

      ensureInventoryRow(db, 'store-main', id);
      if (parsed.data.opening_stock && parsed.data.opening_stock > 0) {
        db.prepare(
          `UPDATE inventory_balances
           SET opening_stock = ?, available_stock = ?, updated_at = ?
           WHERE store_id = 'store-main' AND product_id = ?`
        ).run(parsed.data.opening_stock, parsed.data.opening_stock, ts, id);
        db.prepare(
          `INSERT INTO inventory_ledger
           (id, store_id, product_id, movement_type, quantity_delta, balance_after, reference_type, reference_id, reference_number, notes, created_by, device_id, created_at)
           VALUES (?, 'store-main', ?, 'opening_stock', ?, ?, 'product', ?, ?, 'Opening balance at product creation', ?, ?, ?)`
        ).run(
          newId(),
          id,
          parsed.data.opening_stock,
          parsed.data.opening_stock,
          id,
          parsed.data.sku.toUpperCase(),
          req.user!.id,
          req.user!.device_id,
          ts
        );
      }

      writeAuditLog(db, {
        userId: req.user!.id,
        userName: req.user!.full_name,
        userRole: req.user!.role,
        deviceId: req.user!.device_id,
        action: 'PRODUCT_CREATED',
        module: 'Products',
        recordId: id,
        newValue: { ...parsed.data, sku: parsed.data.sku.toUpperCase() },
      });
      enqueueSyncEvent(db, {
        entityType: 'products',
        entityId: id,
        operation: 'create',
        payload: { id, ...parsed.data, sku: parsed.data.sku.toUpperCase() },
      });
    });
    res.status(201).json({ id });
  } catch (err) {
    if (String(err).includes('UNIQUE')) {
      return res.status(409).json({ error: 'A product with this SKU already exists.' });
    }
    res.status(500).json({ error: 'Failed to create product.' });
  }
});

erpRouter.put('/products/:id', authenticate, requirePermission('products.edit'), (req, res) => {
  const schema = z.object({
    name: z.string().trim().min(2).max(160).optional(),
    name_ar: z.string().trim().max(160).optional(),
    category_id: z.string().nullable().optional(),
    unit: z.string().trim().min(1).max(30).optional(),
    standard_price: z.number().min(0).optional(),
    supplier_id: z.string().nullable().optional(),
    image_url: z.string().trim().max(500).optional(),
    barcode: z.string().trim().max(80).optional(),
    min_stock_level: z.number().min(0).optional(),
    status: z.enum(['active', 'inactive']).optional(),
    description: z.string().trim().max(500).optional(),
  });
  const parsed = schema.safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ error: parsed.error.issues[0]?.message });
  if (parsed.data.image_url && !/^(https?:\/\/|\/api\/uploads\/)/.test(parsed.data.image_url)) {
    return res.status(400).json({ error: 'Invalid product image URL.' });
  }
  const db = getDb();
  const prev = db.prepare(`SELECT * FROM products WHERE id = ?`).get(req.params.id);
  if (!prev) return res.status(404).json({ error: 'Product not found.' });

  // NOTE: Updating standard_price here never alters historical purchase_order_items.unit_price!
  const ts = nowIso();
  const d = parsed.data;
  withTransaction((tx) => {
    tx.prepare(
      `UPDATE products SET
        name = COALESCE(?, name),
        name_ar = COALESCE(?, name_ar),
        category_id = CASE WHEN ? THEN ? ELSE category_id END,
        unit = COALESCE(?, unit),
        standard_price = COALESCE(?, standard_price),
        supplier_id = CASE WHEN ? THEN ? ELSE supplier_id END,
        image_url = COALESCE(?, image_url),
        barcode = COALESCE(?, barcode),
        min_stock_level = COALESCE(?, min_stock_level),
        status = COALESCE(?, status),
        description = COALESCE(?, description),
        version = version + 1,
        updated_at = ?
       WHERE id = ?`
    ).run(
      d.name ?? null,
      d.name_ar ?? null,
      d.category_id !== undefined ? 1 : 0,
      d.category_id ?? null,
      d.unit ?? null,
      d.standard_price ?? null,
      d.supplier_id !== undefined ? 1 : 0,
      d.supplier_id ?? null,
      d.image_url ?? null,
      d.barcode ?? null,
      d.min_stock_level ?? null,
      d.status ?? null,
      d.description ?? null,
      ts,
      req.params.id
    );
    const next = tx.prepare(`SELECT * FROM products WHERE id = ?`).get(req.params.id);
    writeAuditLog(tx, {
      userId: req.user!.id,
      userName: req.user!.full_name,
      userRole: req.user!.role,
      deviceId: req.user!.device_id,
      action: 'PRODUCT_UPDATED',
      module: 'Products',
      recordId: req.params.id,
      previousValue: prev,
      newValue: next,
    });
    enqueueSyncEvent(tx, {
      entityType: 'products',
      entityId: req.params.id,
      operation: 'update',
      payload: next,
    });
  });
  res.json({ ok: true });
});

erpRouter.delete('/products/:id', authenticate, requirePermission('products.delete'), (req, res) => {
  const db = getDb();
  const prev = db.prepare(`SELECT * FROM products WHERE id = ?`).get(req.params.id);
  if (!prev) return res.status(404).json({ error: 'Product not found.' });
  const used = (
    db.prepare(`SELECT COUNT(*) AS cnt FROM purchase_order_items WHERE product_id = ?`).get(req.params.id) as {
      cnt: number;
    }
  ).cnt;
  if (used > 0) {
    db.prepare(`UPDATE products SET status = 'inactive', updated_at = ? WHERE id = ?`).run(nowIso(), req.params.id);
  } else {
    db.prepare(`DELETE FROM products WHERE id = ?`).run(req.params.id);
  }
  writeAuditLog(db, {
    userId: req.user!.id,
    userName: req.user!.full_name,
    userRole: req.user!.role,
    deviceId: req.user!.device_id,
    action: used > 0 ? 'PRODUCT_DEACTIVATED' : 'PRODUCT_DELETED',
    module: 'Products',
    recordId: req.params.id,
    previousValue: prev,
  });
  res.json({ ok: true, deactivated: used > 0 });
});

// --- Suppliers ---
erpRouter.get('/suppliers', authenticate, requirePermission('suppliers.view'), (_req, res) => {
  const db = getDb();
  const suppliers = db
    .prepare(
      `SELECT s.*,
              (SELECT COUNT(*) FROM purchase_orders po WHERE po.supplier_id = s.id AND po.status NOT IN ('cancelled','rejected')) AS po_count,
              COALESCE((SELECT SUM(po.total_amount) FROM purchase_orders po WHERE po.supplier_id = s.id AND po.status IN ('approved','partially_received','fully_received','closed')), 0) AS total_po_amount,
              COALESCE((SELECT SUM(py.amount) FROM payments py WHERE py.supplier_id = s.id AND py.payment_status = 'completed'), 0) AS total_paid
       FROM suppliers s
       ORDER BY s.created_at DESC`
    )
    .all() as Array<{ total_po_amount: number; total_paid: number } & Record<string, unknown>>;
  res.json({
    suppliers: suppliers.map((s) => ({
      ...s,
      balance: Math.max(0, Number(s.total_po_amount || 0) - Number(s.total_paid || 0)),
    })),
  });
});

erpRouter.post('/suppliers', authenticate, requirePermission('suppliers.manage'), (req, res) => {
  const schema = z.object({
    name: z.string().trim().min(2).max(160),
    contact_person: z.string().trim().max(120).optional().default(''),
    phone: z.string().trim().max(40).optional().default(''),
    email: z.string().trim().max(120).optional().default(''),
    address: z.string().trim().max(300).optional().default(''),
    vat_number: z.string().trim().max(64).optional().default(''),
    payment_terms: z.string().trim().max(80).optional().default('Net 30'),
    notes: z.string().trim().max(500).optional().default(''),
  });
  const parsed = schema.safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ error: parsed.error.issues[0]?.message });
  const id = newId();
  const ts = nowIso();
  const db = getDb();
  const code = nextSequenceNumber(db, 'SUP', 'suppliers', 'supplier_code');
  withTransaction((tx) => {
    tx.prepare(
      `INSERT INTO suppliers (id, supplier_code, name, contact_person, phone, email, address, vat_number, payment_terms, notes, status, version, device_id, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'active', 1, ?, ?, ?)`
    ).run(
      id,
      code,
      parsed.data.name,
      parsed.data.contact_person,
      parsed.data.phone,
      parsed.data.email,
      parsed.data.address,
      parsed.data.vat_number,
      parsed.data.payment_terms,
      parsed.data.notes,
      req.user!.device_id,
      ts,
      ts
    );
    writeAuditLog(tx, {
      userId: req.user!.id,
      userName: req.user!.full_name,
      userRole: req.user!.role,
      deviceId: req.user!.device_id,
      action: 'SUPPLIER_CREATED',
      module: 'Suppliers',
      recordId: id,
      newValue: { supplier_code: code, ...parsed.data },
    });
    enqueueSyncEvent(tx, {
      entityType: 'suppliers',
      entityId: id,
      operation: 'create',
      payload: { id, supplier_code: code, ...parsed.data },
    });
  });
  res.status(201).json({ id, supplier_code: code });
});

erpRouter.put('/suppliers/:id', authenticate, requirePermission('suppliers.manage'), (req, res) => {
  const schema = z.object({
    name: z.string().trim().min(2).max(160).optional(),
    contact_person: z.string().trim().max(120).optional(),
    phone: z.string().trim().max(40).optional(),
    email: z.string().trim().max(120).optional(),
    address: z.string().trim().max(300).optional(),
    vat_number: z.string().trim().max(64).optional(),
    payment_terms: z.string().trim().max(80).optional(),
    notes: z.string().trim().max(500).optional(),
    status: z.enum(['active', 'inactive']).optional(),
  });
  const parsed = schema.safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ error: parsed.error.issues[0]?.message });
  const db = getDb();
  const prev = db.prepare(`SELECT * FROM suppliers WHERE id = ?`).get(req.params.id);
  if (!prev) return res.status(404).json({ error: 'Supplier not found.' });
  const d = parsed.data;
  db.prepare(
    `UPDATE suppliers SET
      name = COALESCE(?, name),
      contact_person = COALESCE(?, contact_person),
      phone = COALESCE(?, phone),
      email = COALESCE(?, email),
      address = COALESCE(?, address),
      vat_number = COALESCE(?, vat_number),
      payment_terms = COALESCE(?, payment_terms),
      notes = COALESCE(?, notes),
      status = COALESCE(?, status),
      version = version + 1,
      updated_at = ?
     WHERE id = ?`
  ).run(
    d.name ?? null,
    d.contact_person ?? null,
    d.phone ?? null,
    d.email ?? null,
    d.address ?? null,
    d.vat_number ?? null,
    d.payment_terms ?? null,
    d.notes ?? null,
    d.status ?? null,
    nowIso(),
    req.params.id
  );
  writeAuditLog(db, {
    userId: req.user!.id,
    userName: req.user!.full_name,
    userRole: req.user!.role,
    deviceId: req.user!.device_id,
    action: 'SUPPLIER_UPDATED',
    module: 'Suppliers',
    recordId: req.params.id,
    previousValue: prev,
    newValue: d,
  });
  res.json({ ok: true });
});

// --- Purchase Orders (Catalog selection; snapshot prices; NEVER changes inventory!) ---
erpRouter.get('/purchase-orders', authenticate, requirePermission('po.view'), (req, res) => {
  const db = getDb();
  const status = typeof req.query.status === 'string' ? req.query.status : '';
  const clauses: string[] = [];
  const params: string[] = [];
  if (status && status !== 'all') {
    clauses.push('po.status = ?');
    params.push(status);
  }
  const where = clauses.length > 0 ? `WHERE ${clauses.join(' AND ')}` : '';
  const rows = db
    .prepare(
      `SELECT po.*,
              s.name AS supplier_name,
              d.name AS department_name,
              pr.name AS project_name,
              st.name AS store_name,
              cu.full_name AS created_by_name,
              au.full_name AS approved_by_name,
              COALESCE((SELECT SUM(py.amount) FROM payments py WHERE py.po_id = po.id AND py.payment_status = 'completed'), 0) AS paid_amount
       FROM purchase_orders po
       JOIN suppliers s ON s.id = po.supplier_id
       LEFT JOIN departments d ON d.id = po.department_id
       LEFT JOIN projects pr ON pr.id = po.project_id
       LEFT JOIN stores st ON st.id = po.store_id
       LEFT JOIN users cu ON cu.id = po.created_by
       LEFT JOIN users au ON au.id = po.approved_by
       ${where}
       ORDER BY po.created_at DESC`
    )
    .all(...params) as Array<{ id: string; total_amount: number; paid_amount: number } & Record<string, unknown>>;

  const itemsStmt = db.prepare(`SELECT * FROM purchase_order_items WHERE po_id = ?`);
  const purchase_orders = rows.map((po) => ({
    ...po,
    outstanding_amount: Math.max(0, Number(po.total_amount) - Number(po.paid_amount)),
    items: itemsStmt.all(po.id),
  }));
  res.json({ purchase_orders });
});

erpRouter.post('/purchase-orders', authenticate, requirePermission('po.create'), (req, res) => {
  const schema = z.object({
    supplier_id: z.string().min(1),
    department_id: z.string().nullable().optional(),
    project_id: z.string().nullable().optional(),
    store_id: z.string().optional().default('store-main'),
    order_date: z.string().optional(),
    notes: z.string().trim().max(600).optional().default(''),
    submit_immediately: z.boolean().optional().default(false),
    items: z
      .array(
        z.object({
          product_id: z.string().min(1),
          quantity: z.number().positive(),
          unit_price: z.number().min(0).optional(), // defaults to catalog standard_price and freezes snapshot
        })
      )
      .min(1),
  });
  const parsed = schema.safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ error: parsed.error.issues[0]?.message });

  try {
    const out = withTransaction((db) => {
      const poId = newId();
      const poNumber = nextSequenceNumber(db, 'PO', 'purchase_orders', 'po_number');
      const ts = nowIso();
      const orderDate = parsed.data.order_date || ts.slice(0, 10);
      const status = parsed.data.submit_immediately ? 'submitted' : 'draft';

      let totalAmount = 0;
      const lineItems: Array<{
        id: string;
        product_id: string;
        sku: string;
        product_name: string;
        product_name_ar: string;
        unit: string;
        quantity: number;
        unit_price: number;
        line_total: number;
      }> = [];

      for (const reqItem of parsed.data.items) {
        const prod = db
          .prepare(`SELECT id, sku, name, name_ar, unit, standard_price FROM products WHERE id = ?`)
          .get(reqItem.product_id) as
          | {
              id: string;
              sku: string;
              name: string;
              name_ar: string;
              unit: string;
              standard_price: number;
            }
          | undefined;
        if (!prod) throw new Error('One or more selected products do not exist in the catalog.');
        const unitPrice = reqItem.unit_price !== undefined ? reqItem.unit_price : prod.standard_price;
        const lineTotal = Math.round(reqItem.quantity * unitPrice * 100) / 100;
        totalAmount += lineTotal;
        lineItems.push({
          id: newId(),
          product_id: prod.id,
          sku: prod.sku,
          product_name: prod.name,
          product_name_ar: prod.name_ar,
          unit: prod.unit,
          quantity: reqItem.quantity,
          unit_price: unitPrice,
          line_total: lineTotal,
        });
      }
      totalAmount = Math.round(totalAmount * 100) / 100;

      db.prepare(
        `INSERT INTO purchase_orders (id, po_number, order_date, supplier_id, department_id, project_id, store_id, total_amount, status, notes, created_by, version, device_id, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1, ?, ?, ?)`
      ).run(
        poId,
        poNumber,
        orderDate,
        parsed.data.supplier_id,
        parsed.data.department_id || null,
        parsed.data.project_id || null,
        parsed.data.store_id,
        totalAmount,
        status,
        parsed.data.notes,
        req.user!.id,
        req.user!.device_id,
        ts,
        ts
      );

      const insItem = db.prepare(
        `INSERT INTO purchase_order_items (id, po_id, product_id, sku, product_name, product_name_ar, unit, quantity, unit_price, line_total, received_qty, damaged_qty, rejected_qty)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, 0, 0)`
      );
      for (const li of lineItems) {
        insItem.run(
          li.id,
          poId,
          li.product_id,
          li.sku,
          li.product_name,
          li.product_name_ar,
          li.unit,
          li.quantity,
          li.unit_price,
          li.line_total
        );
      }

      createNotification(db, {
        title: `New Purchase Order: ${poNumber}`,
        titleAr: `أمر شراء جديد: ${poNumber}`,
        message: `${req.user!.full_name} created ${poNumber} (${totalAmount.toFixed(2)}) — status: ${status}.`,
        type: 'info',
        module: 'Purchase Orders',
        recordId: poId,
        targetPermission: 'po.approve',
      });
      writeAuditLog(db, {
        userId: req.user!.id,
        userName: req.user!.full_name,
        userRole: req.user!.role,
        deviceId: req.user!.device_id,
        action: 'PO_CREATED',
        module: 'Purchase Orders',
        recordId: poId,
        newValue: { po_number: poNumber, status, total_amount: totalAmount, items: lineItems.length },
      });
      enqueueSyncEvent(db, {
        entityType: 'purchase_orders',
        entityId: poId,
        operation: 'create',
        payload: { po_number: poNumber, status, total_amount: totalAmount },
      });

      return { id: poId, po_number: poNumber, status, total_amount: totalAmount };
    });
    res.status(201).json(out);
  } catch (err) {
    res.status(400).json({ error: err instanceof Error ? err.message : 'Failed to create PO.' });
  }
});

erpRouter.post('/purchase-orders/:id/action', authenticate, (req, res) => {
  const schema = z.object({
    action: z.enum(['submit', 'approve', 'reject', 'cancel', 'close']),
    reason: z.string().trim().max(400).optional().default(''),
  });
  const parsed = schema.safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ error: 'Invalid action.' });
  const { action, reason } = parsed.data;

  // Enforce action-specific permissions strictly on the server
  if (action === 'submit' && !hasPermission(req.user!, 'po.create') && !hasPermission(req.user!, 'po.edit')) {
    return res.status(403).json({ error: 'Missing permission to submit purchase orders.' });
  }
  if ((action === 'approve' || action === 'reject') && !hasPermission(req.user!, 'po.approve')) {
    return res.status(403).json({ error: 'Missing permission: po.approve' });
  }
  if ((action === 'cancel' || action === 'close') && !hasPermission(req.user!, 'po.cancel')) {
    return res.status(403).json({ error: 'Missing permission: po.cancel' });
  }

  try {
    const updated = withTransaction((db) => {
      const po = db.prepare(`SELECT * FROM purchase_orders WHERE id = ?`).get(req.params.id) as
        | { id: string; po_number: string; status: string; version: number }
        | undefined;
      if (!po) {
        const e = new Error('Purchase order not found.') as Error & { status?: number };
        e.status = 404;
        throw e;
      }

      const transitions: Record<string, { from: string[]; to: string }> = {
        submit: { from: ['draft'], to: 'submitted' },
        approve: { from: ['draft', 'submitted'], to: 'approved' },
        reject: { from: ['submitted'], to: 'rejected' },
        cancel: { from: ['draft', 'submitted', 'approved'], to: 'cancelled' },
        close: { from: ['fully_received', 'partially_received'], to: 'closed' },
      };
      const rule = transitions[action];
      if (!rule.from.includes(po.status)) {
        throw new Error(`Cannot ${action} a purchase order currently in "${po.status}" status.`);
      }

      const ts = nowIso();
      db.prepare(
        `UPDATE purchase_orders
         SET status = ?,
             approved_by = CASE WHEN ? = 'approve' THEN ? ELSE approved_by END,
             approved_at = CASE WHEN ? = 'approve' THEN ? ELSE approved_at END,
             notes = CASE WHEN ? != '' THEN notes || char(10) || ? ELSE notes END,
             version = version + 1,
             updated_at = ?
         WHERE id = ?`
      ).run(
        rule.to,
        action,
        req.user!.id,
        action,
        ts,
        reason,
        `[${action.toUpperCase()} by ${req.user!.full_name}]: ${reason}`,
        ts,
        po.id
      );

      if (action === 'approve') {
        createNotification(db, {
          title: `PO Approved — Pending Receiving: ${po.po_number}`,
          titleAr: `تم اعتماد أمر الشراء: ${po.po_number}`,
          message: `${po.po_number} approved by ${req.user!.full_name}. Ready for Store Keeper goods receiving.`,
          type: 'success',
          module: 'Purchase Orders',
          recordId: po.id,
          targetPermission: 'grn.receive',
        });
      } else if (action === 'reject') {
        createNotification(db, {
          title: `PO Rejected: ${po.po_number}`,
          titleAr: `تم رفض أمر الشراء: ${po.po_number}`,
          message: `${po.po_number} rejected by ${req.user!.full_name}. ${reason}`,
          type: 'warning',
          module: 'Purchase Orders',
          recordId: po.id,
          targetPermission: 'po.create',
        });
      }

      writeAuditLog(db, {
        userId: req.user!.id,
        userName: req.user!.full_name,
        userRole: req.user!.role,
        deviceId: req.user!.device_id,
        action: `PO_${action.toUpperCase()}`,
        module: 'Purchase Orders',
        recordId: po.id,
        previousValue: { status: po.status },
        newValue: { status: rule.to },
        approvalDetails: reason || null,
      });
      enqueueSyncEvent(db, {
        entityType: 'purchase_orders',
        entityId: po.id,
        operation: 'approve',
        payload: { po_number: po.po_number, status: rule.to, action },
        baseVersion: po.version,
      });
      return { id: po.id, status: rule.to };
    });
    res.json(updated);
  } catch (err) {
    const e = err as Error & { status?: number };
    res.status(e.status || 400).json({ error: e.message });
  }
});

// --- Goods Receiving / GRN (ONLY confirmed GRN increases inventory! Idempotency prevents duplicates!) ---
erpRouter.get('/grn', authenticate, requirePermission('grn.view'), (_req, res) => {
  const db = getDb();
  const rows = db
    .prepare(
      `SELECT g.*,
              po.po_number,
              s.name AS supplier_name,
              st.name AS store_name,
              ru.full_name AS received_by_name,
              cu.full_name AS confirmed_by_name
       FROM goods_receipts g
       JOIN purchase_orders po ON po.id = g.po_id
       JOIN suppliers s ON s.id = po.supplier_id
       LEFT JOIN stores st ON st.id = g.store_id
       LEFT JOIN users ru ON ru.id = g.received_by
       LEFT JOIN users cu ON cu.id = g.confirmed_by
       ORDER BY g.created_at DESC`
    )
    .all() as Array<{ id: string } & Record<string, unknown>>;

  const itemsStmt = db.prepare(
    `SELECT gi.*, p.sku, p.name AS product_name, p.unit
     FROM goods_receipt_items gi
     JOIN products p ON p.id = gi.product_id
     WHERE gi.grn_id = ?`
  );
  res.json({
    grns: rows.map((r) => ({ ...r, items: itemsStmt.all(r.id) })),
  });
});

function applyGrnConfirmationAtomic(
  db: ReturnType<typeof getDb>,
  grnId: string,
  actor: { id: string; full_name: string; role: string; device_id: string }
) {
  const grn = db.prepare(`SELECT * FROM goods_receipts WHERE id = ?`).get(grnId) as
    | {
        id: string;
        grn_number: string;
        po_id: string;
        store_id: string;
        status: string;
        idempotency_key: string;
      }
    | undefined;
  if (!grn) throw new Error('GRN not found.');
  if (grn.status === 'confirmed') {
    throw new Error('This GRN is already confirmed. Duplicate stock updates are prevented.');
  }
  if (grn.status === 'reversed') {
    throw new Error('Cannot confirm a reversed GRN.');
  }

  const items = db
    .prepare(`SELECT * FROM goods_receipt_items WHERE grn_id = ?`)
    .all(grn.id) as Array<{
    id: string;
    po_item_id: string;
    product_id: string;
    received_qty: number;
    damaged_qty: number;
    rejected_qty: number;
  }>;

  const ts = nowIso();
  for (const item of items) {
    const poItem = db
      .prepare(`SELECT quantity, received_qty, product_name FROM purchase_order_items WHERE id = ?`)
      .get(item.po_item_id) as { quantity: number; received_qty: number; product_name: string };

    const remaining = poItem.quantity - poItem.received_qty;
    if (item.received_qty > remaining + 0.0001) {
      throw new Error(
        `Received quantity (${item.received_qty}) for ${poItem.product_name} exceeds remaining PO quantity (${remaining}).`
      );
    }

    // Update PO item received/damaged/rejected tallies
    db.prepare(
      `UPDATE purchase_order_items
       SET received_qty = received_qty + ?,
           damaged_qty = damaged_qty + ?,
           rejected_qty = rejected_qty + ?
       WHERE id = ?`
    ).run(item.received_qty, item.damaged_qty, item.rejected_qty, item.po_item_id);

    // Increase inventory ONLY by accepted received_qty (NOT damaged/rejected)
    if (item.received_qty > 0) {
      ensureInventoryRow(db, grn.store_id, item.product_id);
      db.prepare(
        `UPDATE inventory_balances
         SET received_stock = received_stock + ?,
             available_stock = available_stock + ?,
             updated_at = ?
         WHERE store_id = ? AND product_id = ?`
      ).run(item.received_qty, item.received_qty, ts, grn.store_id, item.product_id);

      const bal = db
        .prepare(`SELECT available_stock FROM inventory_balances WHERE store_id = ? AND product_id = ?`)
        .get(grn.store_id, item.product_id) as { available_stock: number };

      // Ledger idempotency key guarantees this GRN line can never update stock twice
      db.prepare(
        `INSERT INTO inventory_ledger
         (id, store_id, product_id, movement_type, quantity_delta, balance_after, reference_type, reference_id, reference_number, idempotency_key, notes, created_by, device_id, created_at)
         VALUES (?, ?, ?, 'grn_receipt', ?, ?, 'grn', ?, ?, ?, ?, ?, ?, ?)`
      ).run(
        newId(),
        grn.store_id,
        item.product_id,
        item.received_qty,
        bal.available_stock,
        grn.id,
        grn.grn_number,
        `grn:${grn.id}:${item.id}`,
        `Confirmed delivery (${item.damaged_qty} damaged, ${item.rejected_qty} rejected)`,
        actor.id,
        actor.device_id,
        ts
      );
      checkAndNotifyLowStock(db, grn.store_id, item.product_id);
    }
  }

  // Recompute PO status from line totals
  const poTotals = db
    .prepare(`SELECT SUM(quantity) AS ordered, SUM(received_qty) AS received FROM purchase_order_items WHERE po_id = ?`)
    .get(grn.po_id) as { ordered: number; received: number };

  const newPoStatus =
    poTotals.received + 0.0001 >= poTotals.ordered
      ? 'fully_received'
      : poTotals.received > 0
      ? 'partially_received'
      : 'approved';

  db.prepare(`UPDATE purchase_orders SET status = ?, version = version + 1, updated_at = ? WHERE id = ?`).run(
    newPoStatus,
    ts,
    grn.po_id
  );
  db.prepare(
    `UPDATE goods_receipts SET status = 'confirmed', confirmed_by = ?, confirmed_at = ?, version = version + 1, updated_at = ? WHERE id = ?`
  ).run(actor.id, ts, ts, grn.id);

  createNotification(db, {
    title: `Goods Received: ${grn.grn_number}`,
    titleAr: `تم استلام البضائع: ${grn.grn_number}`,
    message: `${grn.grn_number} confirmed by ${actor.full_name}. Inventory updated and PO marked ${newPoStatus.replace('_', ' ')}.`,
    type: 'success',
    module: 'Goods Receiving',
    recordId: grn.id,
    targetPermission: 'inventory.view',
  });

  writeAuditLog(db, {
    userId: actor.id,
    userName: actor.full_name,
    userRole: actor.role,
    deviceId: actor.device_id,
    action: 'GRN_CONFIRMED_INVENTORY_UPDATED',
    module: 'Goods Receiving',
    recordId: grn.id,
    newValue: { grn_number: grn.grn_number, new_po_status: newPoStatus },
  });
  enqueueSyncEvent(db, {
    entityType: 'goods_receipts',
    entityId: grn.id,
    operation: 'confirm',
    payload: { grn_number: grn.grn_number, po_id: grn.po_id, new_po_status: newPoStatus },
  });

  return { grn_status: 'confirmed', po_status: newPoStatus };
}

erpRouter.post('/grn', authenticate, requirePermission('grn.receive'), (req, res) => {
  const schema = z.object({
    po_id: z.string().min(1),
    received_date: z.string().optional(),
    delivery_note_ref: z.string().trim().max(120).optional().default(''),
    invoice_ref: z.string().trim().max(120).optional().default(''),
    attachment_name: z.string().trim().max(160).optional().default(''),
    attachment_url: z.string().trim().max(500).optional().default(''),
    notes: z.string().trim().max(500).optional().default(''),
    idempotency_key: z.string().trim().min(6).max(120),
    confirm_now: z.boolean().optional().default(true),
    items: z
      .array(
        z.object({
          po_item_id: z.string().min(1),
          received_qty: z.number().min(0),
          damaged_qty: z.number().min(0).optional().default(0),
          rejected_qty: z.number().min(0).optional().default(0),
        })
      )
      .min(1),
  });
  const parsed = schema.safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ error: parsed.error.issues[0]?.message });
  if (parsed.data.confirm_now && !hasPermission(req.user!, 'grn.approve')) {
    return res.status(403).json({ error: 'Missing permission to confirm goods receiving: grn.approve' });
  }
  if (parsed.data.attachment_url && !/^\/api\/uploads\//.test(parsed.data.attachment_url)) {
    return res.status(400).json({ error: 'Invalid attachment reference.' });
  }

  try {
    const result = withTransaction((db) => {
      // Idempotency guard: duplicate GRN submissions are strictly rejected
      const dup = db
        .prepare(`SELECT id, grn_number FROM goods_receipts WHERE idempotency_key = ?`)
        .get(parsed.data.idempotency_key) as { id: string; grn_number: string } | undefined;
      if (dup) {
        const err = new Error(`Duplicate submission blocked. Already recorded as ${dup.grn_number}.`) as Error & {
          status?: number;
        };
        err.status = 409;
        throw err;
      }

      const po = db
        .prepare(`SELECT id, po_number, store_id, status FROM purchase_orders WHERE id = ?`)
        .get(parsed.data.po_id) as { id: string; po_number: string; store_id: string; status: string } | undefined;
      if (!po) throw new Error('Purchase order not found.');
      if (!['approved', 'partially_received'].includes(po.status)) {
        throw new Error(`Goods can only be received against approved or partially received purchase orders (current: ${po.status}).`);
      }

      const grnId = newId();
      const grnNumber = nextSequenceNumber(db, 'GRN', 'goods_receipts', 'grn_number');
      const ts = nowIso();
      const receivedDate = parsed.data.received_date || ts.slice(0, 10);

      let anyQty = false;
      const lines: Array<{
        po_item_id: string;
        product_id: string;
        ordered_qty: number;
        prev_received_qty: number;
        received_qty: number;
        damaged_qty: number;
        rejected_qty: number;
        unit_cost: number;
      }> = [];

      for (const reqItem of parsed.data.items) {
        const poItem = db
          .prepare(`SELECT * FROM purchase_order_items WHERE id = ? AND po_id = ?`)
          .get(reqItem.po_item_id, po.id) as
          | {
              id: string;
              product_id: string;
              product_name: string;
              quantity: number;
              received_qty: number;
              unit_price: number;
            }
          | undefined;
        if (!poItem) throw new Error('Invalid PO item referenced in GRN.');
        const remaining = poItem.quantity - poItem.received_qty;
        if (reqItem.received_qty > remaining + 0.0001) {
          throw new Error(
            `Cannot receive ${reqItem.received_qty} for ${poItem.product_name}; only ${remaining} remaining on ${po.po_number}.`
          );
        }
        if (reqItem.received_qty + reqItem.damaged_qty + reqItem.rejected_qty > 0) {
          anyQty = true;
          lines.push({
            po_item_id: poItem.id,
            product_id: poItem.product_id,
            ordered_qty: poItem.quantity,
            prev_received_qty: poItem.received_qty,
            received_qty: reqItem.received_qty,
            damaged_qty: reqItem.damaged_qty,
            rejected_qty: reqItem.rejected_qty,
            unit_cost: poItem.unit_price,
          });
        }
      }
      if (!anyQty) throw new Error('Enter at least one received, damaged, or rejected quantity.');

      db.prepare(
        `INSERT INTO goods_receipts (id, grn_number, po_id, store_id, received_date, delivery_note_ref, invoice_ref, attachment_name, attachment_url, notes, status, idempotency_key, received_by, version, device_id, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'draft', ?, ?, 1, ?, ?, ?)`
      ).run(
        grnId,
        grnNumber,
        po.id,
        po.store_id,
        receivedDate,
        parsed.data.delivery_note_ref,
        parsed.data.invoice_ref,
        parsed.data.attachment_name,
        parsed.data.attachment_url,
        parsed.data.notes,
        parsed.data.idempotency_key,
        req.user!.id,
        req.user!.device_id,
        ts,
        ts
      );

      const insItem = db.prepare(
        `INSERT INTO goods_receipt_items (id, grn_id, po_item_id, product_id, ordered_qty, prev_received_qty, received_qty, damaged_qty, rejected_qty, unit_cost)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
      );
      for (const l of lines) {
        insItem.run(
          newId(),
          grnId,
          l.po_item_id,
          l.product_id,
          l.ordered_qty,
          l.prev_received_qty,
          l.received_qty,
          l.damaged_qty,
          l.rejected_qty,
          l.unit_cost
        );
      }

      if (parsed.data.confirm_now) {
        const confirmRes = applyGrnConfirmationAtomic(db, grnId, req.user!);
        return { id: grnId, grn_number: grnNumber, ...confirmRes };
      }

      writeAuditLog(db, {
        userId: req.user!.id,
        userName: req.user!.full_name,
        userRole: req.user!.role,
        deviceId: req.user!.device_id,
        action: 'GRN_DRAFT_CREATED',
        module: 'Goods Receiving',
        recordId: grnId,
        newValue: { grn_number: grnNumber, po_number: po.po_number },
      });
      return { id: grnId, grn_number: grnNumber, grn_status: 'draft', po_status: po.status };
    });
    res.status(201).json(result);
  } catch (err) {
    const e = err as Error & { status?: number };
    res.status(e.status || 400).json({ error: e.message });
  }
});

erpRouter.post('/grn/:id/confirm', authenticate, requirePermission('grn.approve'), (req, res) => {
  try {
    const out = withTransaction((db) => applyGrnConfirmationAtomic(db, req.params.id, req.user!));
    res.json(out);
  } catch (err) {
    res.status(400).json({ error: err instanceof Error ? err.message : 'Confirmation failed.' });
  }
});

erpRouter.post('/grn/:id/reverse', authenticate, requirePermission('grn.reverse'), (req, res) => {
  const schema = z.object({ reason: z.string().trim().min(5).max(400) });
  const parsed = schema.safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ error: 'A mandatory reversal reason (min 5 chars) is required.' });
  try {
    withTransaction((db) => {
      const grn = db.prepare(`SELECT * FROM goods_receipts WHERE id = ?`).get(req.params.id) as
        | { id: string; grn_number: string; po_id: string; store_id: string; status: string }
        | undefined;
      if (!grn) throw new Error('GRN not found.');
      if (grn.status !== 'confirmed') throw new Error('Only confirmed GRNs can be reversed.');

      const items = db
        .prepare(`SELECT * FROM goods_receipt_items WHERE grn_id = ?`)
        .all(grn.id) as Array<{
        id: string;
        po_item_id: string;
        product_id: string;
        received_qty: number;
        damaged_qty: number;
        rejected_qty: number;
      }>;
      const ts = nowIso();
      for (const item of items) {
        if (item.received_qty > 0) {
          db.prepare(
            `UPDATE inventory_balances
             SET received_stock = received_stock - ?,
                 available_stock = available_stock - ?,
                 updated_at = ?
             WHERE store_id = ? AND product_id = ?`
          ).run(item.received_qty, item.received_qty, ts, grn.store_id, item.product_id);
          const bal = db
            .prepare(`SELECT available_stock FROM inventory_balances WHERE store_id = ? AND product_id = ?`)
            .get(grn.store_id, item.product_id) as { available_stock: number };
          db.prepare(
            `INSERT INTO inventory_ledger
             (id, store_id, product_id, movement_type, quantity_delta, balance_after, reference_type, reference_id, reference_number, notes, created_by, device_id, created_at)
             VALUES (?, ?, ?, 'grn_reversal', ?, ?, 'grn', ?, ?, ?, ?, ?, ?)`
          ).run(
            newId(),
            grn.store_id,
            item.product_id,
            -item.received_qty,
            bal.available_stock,
            grn.id,
            grn.grn_number,
            `GRN Reversal: ${parsed.data.reason}`,
            req.user!.id,
            req.user!.device_id,
            ts
          );
        }
        db.prepare(
          `UPDATE purchase_order_items
           SET received_qty = MAX(0, received_qty - ?),
               damaged_qty = MAX(0, damaged_qty - ?),
               rejected_qty = MAX(0, rejected_qty - ?)
           WHERE id = ?`
        ).run(item.received_qty, item.damaged_qty, item.rejected_qty, item.po_item_id);
      }

      db.prepare(`UPDATE goods_receipts SET status = 'reversed', updated_at = ? WHERE id = ?`).run(ts, grn.id);
      const poTotals = db
        .prepare(`SELECT SUM(quantity) AS ordered, SUM(received_qty) AS received FROM purchase_order_items WHERE po_id = ?`)
        .get(grn.po_id) as { ordered: number; received: number };
      const poStatus = poTotals.received > 0 ? 'partially_received' : 'approved';
      db.prepare(`UPDATE purchase_orders SET status = ?, updated_at = ? WHERE id = ?`).run(poStatus, ts, grn.po_id);

      writeAuditLog(db, {
        userId: req.user!.id,
        userName: req.user!.full_name,
        userRole: req.user!.role,
        deviceId: req.user!.device_id,
        action: 'GRN_REVERSED',
        module: 'Goods Receiving',
        recordId: grn.id,
        approvalDetails: parsed.data.reason,
      });
    });
    res.json({ ok: true });
  } catch (err) {
    res.status(400).json({ error: err instanceof Error ? err.message : 'Reversal failed.' });
  }
});

// --- Payments (Independent from Goods Receiving & Inventory!) ---
erpRouter.get('/payments', authenticate, requirePermission('payments.view'), (_req, res) => {
  const db = getDb();
  const payments = db
    .prepare(
      `SELECT py.*,
              po.po_number,
              po.total_amount AS po_total,
              s.name AS supplier_name,
              ru.full_name AS recorded_by_name,
              au.full_name AS approved_by_name
       FROM payments py
       JOIN purchase_orders po ON po.id = py.po_id
       JOIN suppliers s ON s.id = py.supplier_id
       LEFT JOIN users ru ON ru.id = py.recorded_by
       LEFT JOIN users au ON au.id = py.approved_by
       ORDER BY py.created_at DESC`
    )
    .all();
  res.json({ payments });
});

erpRouter.post('/payments', authenticate, requirePermission('payments.record'), (req, res) => {
  const schema = z.object({
    po_id: z.string().min(1),
    payment_date: z.string().optional(),
    amount: z.number().positive(),
    method: z.enum(['Bank Transfer', 'Check', 'Cash', 'Card', 'Wire / SADAD']),
    transaction_ref: z.string().trim().max(120).optional().default(''),
    attachment_name: z.string().trim().max(160).optional().default(''),
    attachment_url: z.string().trim().max(500).optional().default(''),
    notes: z.string().trim().max(500).optional().default(''),
    idempotency_key: z.string().trim().min(6).max(120),
  });
  const parsed = schema.safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ error: parsed.error.issues[0]?.message });
  if (parsed.data.attachment_url && !/^\/api\/uploads\//.test(parsed.data.attachment_url)) {
    return res.status(400).json({ error: 'Invalid receipt attachment reference.' });
  }

  try {
    const out = withTransaction((db) => {
      const dup = db
        .prepare(`SELECT payment_number FROM payments WHERE idempotency_key = ?`)
        .get(parsed.data.idempotency_key) as { payment_number: string } | undefined;
      if (dup) {
        const e = new Error(`Duplicate payment prevented. Already recorded as ${dup.payment_number}.`) as Error & {
          status?: number;
        };
        e.status = 409;
        throw e;
      }

      const po = db
        .prepare(`SELECT id, po_number, supplier_id, total_amount, status FROM purchase_orders WHERE id = ?`)
        .get(parsed.data.po_id) as
        | { id: string; po_number: string; supplier_id: string; total_amount: number; status: string }
        | undefined;
      if (!po) throw new Error('Purchase order not found.');
      if (!['approved', 'partially_received', 'fully_received', 'closed'].includes(po.status)) {
        throw new Error('Payments can only be recorded against approved purchase orders.');
      }

      const activeTotal = (
        db
          .prepare(
            `SELECT COALESCE(SUM(amount), 0) AS val FROM payments WHERE po_id = ? AND payment_status != 'reversed' AND approval_status != 'rejected'`
          )
          .get(po.id) as { val: number }
      ).val;
      const outstanding = Math.round((po.total_amount - activeTotal) * 100) / 100;
      if (parsed.data.amount > outstanding + 0.01) {
        throw new Error(
          `Payment amount (${parsed.data.amount.toFixed(2)}) exceeds remaining PO balance (${outstanding.toFixed(2)}).`
        );
      }

      const id = newId();
      const paymentNumber = nextSequenceNumber(db, 'PAY', 'payments', 'payment_number');
      const ts = nowIso();
      const payDate = parsed.data.payment_date || ts.slice(0, 10);

      db.prepare(
        `INSERT INTO payments (id, payment_number, po_id, supplier_id, payment_date, amount, method, transaction_ref, attachment_name, attachment_url, notes, approval_status, payment_status, idempotency_key, recorded_by, version, device_id, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'pending', 'draft', ?, ?, 1, ?, ?, ?)`
      ).run(
        id,
        paymentNumber,
        po.id,
        po.supplier_id,
        payDate,
        parsed.data.amount,
        parsed.data.method,
        parsed.data.transaction_ref,
        parsed.data.attachment_name,
        parsed.data.attachment_url,
        parsed.data.notes,
        parsed.data.idempotency_key,
        req.user!.id,
        req.user!.device_id,
        ts,
        ts
      );

      createNotification(db, {
        title: `Payment Recorded: ${paymentNumber}`,
        titleAr: `تم تسجيل دفعة: ${paymentNumber}`,
        message: `${req.user!.full_name} recorded ${parsed.data.amount.toFixed(2)} against ${po.po_number}.`,
        type: 'info',
        module: 'Payments',
        recordId: id,
        targetPermission: 'payments.approve',
      });
      writeAuditLog(db, {
        userId: req.user!.id,
        userName: req.user!.full_name,
        userRole: req.user!.role,
        deviceId: req.user!.device_id,
        action: 'PAYMENT_RECORDED',
        module: 'Payments',
        recordId: id,
        newValue: { payment_number: paymentNumber, po_number: po.po_number, amount: parsed.data.amount },
      });
      enqueueSyncEvent(db, {
        entityType: 'payments',
        entityId: id,
        operation: 'create',
        payload: { payment_number: paymentNumber, po_id: po.id, amount: parsed.data.amount },
      });

      return { id, payment_number: paymentNumber, outstanding_after_pending: Math.max(0, outstanding - parsed.data.amount) };
    });
    res.status(201).json(out);
  } catch (err) {
    const e = err as Error & { status?: number };
    res.status(e.status || 400).json({ error: e.message });
  }
});

erpRouter.post('/payments/:id/action', authenticate, (req, res) => {
  const schema = z.object({
    action: z.enum(['approve', 'reject', 'complete', 'reverse']),
    reason: z.string().trim().max(400).optional().default(''),
  });
  const parsed = schema.safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ error: 'Invalid payment action.' });
  const { action, reason } = parsed.data;

  if ((action === 'approve' || action === 'reject') && !hasPermission(req.user!, 'payments.approve')) {
    return res.status(403).json({ error: 'Missing permission: payments.approve' });
  }
  if (action === 'complete' && !hasPermission(req.user!, 'payments.complete')) {
    return res.status(403).json({ error: 'Missing permission: payments.complete' });
  }
  if (action === 'reverse' && !hasPermission(req.user!, 'payments.reverse')) {
    return res.status(403).json({ error: 'Missing permission: payments.reverse' });
  }
  if (action === 'reverse' && reason.length < 5) {
    return res.status(400).json({ error: 'A reversal reason (min 5 chars) is mandatory.' });
  }

  try {
    withTransaction((db) => {
      const py = db.prepare(`SELECT * FROM payments WHERE id = ?`).get(req.params.id) as
        | {
            id: string;
            payment_number: string;
            amount: number;
            approval_status: string;
            payment_status: string;
          }
        | undefined;
      if (!py) throw new Error('Payment record not found.');
      const ts = nowIso();

      if (action === 'approve') {
        if (py.approval_status !== 'pending') throw new Error('Only pending payments can be approved.');
        db.prepare(`UPDATE payments SET approval_status = 'approved', approved_by = ?, updated_at = ? WHERE id = ?`).run(
          req.user!.id,
          ts,
          py.id
        );
        createNotification(db, {
          title: `Payment Approved: ${py.payment_number}`,
          titleAr: `تم اعتماد الدفعة: ${py.payment_number}`,
          message: `${py.payment_number} (${py.amount.toFixed(2)}) approved by ${req.user!.full_name}.`,
          type: 'success',
          module: 'Payments',
          recordId: py.id,
          targetPermission: 'payments.complete',
        });
      } else if (action === 'reject') {
        if (py.approval_status !== 'pending') throw new Error('Only pending payments can be rejected.');
        db.prepare(`UPDATE payments SET approval_status = 'rejected', updated_at = ? WHERE id = ?`).run(ts, py.id);
      } else if (action === 'complete') {
        if (py.payment_status === 'completed') throw new Error('Payment is already marked completed.');
        if (py.payment_status === 'reversed') throw new Error('Cannot complete a reversed payment.');
        const settings = db.prepare(`SELECT require_payment_approval FROM company_settings WHERE id = 1`).get() as {
          require_payment_approval: number;
        };
        if (settings.require_payment_approval === 1 && py.approval_status !== 'approved') {
          throw new Error('Payment must be approved before it can be marked completed.');
        }
        db.prepare(
          `UPDATE payments SET payment_status = 'completed', completed_by = ?, completed_at = ?, updated_at = ? WHERE id = ?`
        ).run(req.user!.id, ts, ts, py.id);
      } else if (action === 'reverse') {
        if (py.payment_status !== 'completed') throw new Error('Only completed payments can be reversed.');
        db.prepare(
          `UPDATE payments SET payment_status = 'reversed', notes = notes || char(10) || ?, updated_at = ? WHERE id = ?`
        ).run(`[REVERSED by ${req.user!.full_name}]: ${reason}`, ts, py.id);
      }

      writeAuditLog(db, {
        userId: req.user!.id,
        userName: req.user!.full_name,
        userRole: req.user!.role,
        deviceId: req.user!.device_id,
        action: `PAYMENT_${action.toUpperCase()}`,
        module: 'Payments',
        recordId: py.id,
        previousValue: { approval_status: py.approval_status, payment_status: py.payment_status },
        newValue: { action, reason },
        approvalDetails: reason || null,
      });
      enqueueSyncEvent(db, {
        entityType: 'payments',
        entityId: py.id,
        operation: action === 'reverse' ? 'reverse' : action === 'complete' ? 'confirm' : 'approve',
        payload: { action, reason },
      });
    });
    res.json({ ok: true });
  } catch (err) {
    res.status(400).json({ error: err instanceof Error ? err.message : 'Payment update failed.' });
  }
});

// --- Inventory ---
erpRouter.get('/inventory', authenticate, requirePermission('inventory.view'), (req, res) => {
  const db = getDb();
  const storeId = typeof req.query.store_id === 'string' ? req.query.store_id : '';
  const lowOnly = req.query.low_only === '1';
  const clauses: string[] = [];
  const params: string[] = [];
  if (storeId && storeId !== 'all') {
    clauses.push('ib.store_id = ?');
    params.push(storeId);
  }
  if (lowOnly) {
    clauses.push('p.min_stock_level > 0 AND ib.available_stock <= p.min_stock_level');
  }
  const where = clauses.length > 0 ? `WHERE ${clauses.join(' AND ')}` : '';
  const balances = db
    .prepare(
      `SELECT ib.*,
              st.name AS store_name,
              p.sku, p.name AS product_name, p.name_ar AS product_name_ar,
              p.unit, p.min_stock_level, p.standard_price,
              COALESCE(c.name, 'Uncategorized') AS category_name
       FROM inventory_balances ib
       JOIN stores st ON st.id = ib.store_id
       JOIN products p ON p.id = ib.product_id
       LEFT JOIN product_categories c ON c.id = p.category_id
       ${where}
       ORDER BY p.name ASC`
    )
    .all(...params);
  res.json({ balances });
});

erpRouter.get('/inventory/ledger', authenticate, requirePermission('inventory.view'), (req, res) => {
  const db = getDb();
  const productId = typeof req.query.product_id === 'string' ? req.query.product_id : '';
  const where = productId ? 'WHERE l.product_id = ?' : '';
  const params = productId ? [productId] : [];
  const ledger = db
    .prepare(
      `SELECT l.*, st.name AS store_name, p.sku, p.name AS product_name, u.full_name AS created_by_name
       FROM inventory_ledger l
       JOIN stores st ON st.id = l.store_id
       JOIN products p ON p.id = l.product_id
       LEFT JOIN users u ON u.id = l.created_by
       ${where}
       ORDER BY l.created_at DESC LIMIT 300`
    )
    .all(...params);
  res.json({ ledger });
});

erpRouter.post('/inventory/adjust', authenticate, requirePermission('inventory.adjust'), (req, res) => {
  const schema = z.object({
    store_id: z.string().min(1),
    product_id: z.string().min(1),
    quantity_delta: z.number().refine((v) => v !== 0, 'Adjustment delta cannot be zero.'),
    reason: z.string().trim().min(4).max(400),
  });
  const parsed = schema.safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ error: parsed.error.issues[0]?.message });

  try {
    withTransaction((db) => {
      ensureInventoryRow(db, parsed.data.store_id, parsed.data.product_id);
      const settings = db.prepare(`SELECT allow_negative_stock FROM company_settings WHERE id = 1`).get() as {
        allow_negative_stock: number;
      };
      const cur = db
        .prepare(`SELECT available_stock FROM inventory_balances WHERE store_id = ? AND product_id = ?`)
        .get(parsed.data.store_id, parsed.data.product_id) as { available_stock: number };

      const nextQty = cur.available_stock + parsed.data.quantity_delta;
      if (nextQty < 0 && settings.allow_negative_stock !== 1) {
        throw new Error(`Negative stock prevented (current: ${cur.available_stock}, delta: ${parsed.data.quantity_delta}).`);
      }

      const ts = nowIso();
      db.prepare(
        `UPDATE inventory_balances
         SET adjustments = adjustments + ?, available_stock = available_stock + ?, updated_at = ?
         WHERE store_id = ? AND product_id = ?`
      ).run(parsed.data.quantity_delta, parsed.data.quantity_delta, ts, parsed.data.store_id, parsed.data.product_id);

      db.prepare(
        `INSERT INTO inventory_ledger
         (id, store_id, product_id, movement_type, quantity_delta, balance_after, reference_type, reference_id, reference_number, notes, created_by, device_id, created_at)
         VALUES (?, ?, ?, 'adjustment', ?, ?, 'adjustment', ?, 'ADJ', ?, ?, ?, ?)`
      ).run(
        newId(),
        parsed.data.store_id,
        parsed.data.product_id,
        parsed.data.quantity_delta,
        nextQty,
        parsed.data.product_id,
        parsed.data.reason,
        req.user!.id,
        req.user!.device_id,
        ts
      );
      checkAndNotifyLowStock(db, parsed.data.store_id, parsed.data.product_id);
      writeAuditLog(db, {
        userId: req.user!.id,
        userName: req.user!.full_name,
        userRole: req.user!.role,
        deviceId: req.user!.device_id,
        action: 'INVENTORY_ADJUSTED',
        module: 'Inventory',
        recordId: parsed.data.product_id,
        previousValue: { available_stock: cur.available_stock },
        newValue: { available_stock: nextQty, delta: parsed.data.quantity_delta, reason: parsed.data.reason },
      });
      enqueueSyncEvent(db, {
        entityType: 'inventory_balances',
        entityId: parsed.data.product_id,
        operation: 'update',
        payload: { store_id: parsed.data.store_id, delta: parsed.data.quantity_delta, reason: parsed.data.reason },
      });
    });
    res.json({ ok: true });
  } catch (err) {
    res.status(400).json({ error: err instanceof Error ? err.message : 'Adjustment failed.' });
  }
});

// --- Stock Issues & Store-to-Store Transfers ---
erpRouter.get('/stock-requests', authenticate, requirePermission('inventory.view'), (_req, res) => {
  const db = getDb();
  const rows = db
    .prepare(
      `SELECT sr.*,
              fs.name AS from_store_name,
              ts.name AS to_store_name,
              d.name AS department_name,
              pr.name AS project_name,
              ru.full_name AS requested_by_name,
              au.full_name AS approved_by_name
       FROM stock_requests sr
       JOIN stores fs ON fs.id = sr.from_store_id
       LEFT JOIN stores ts ON ts.id = sr.to_store_id
       LEFT JOIN departments d ON d.id = sr.department_id
       LEFT JOIN projects pr ON pr.id = sr.project_id
       LEFT JOIN users ru ON ru.id = sr.requested_by
       LEFT JOIN users au ON au.id = sr.approved_by
       ORDER BY sr.created_at DESC`
    )
    .all() as Array<{ id: string } & Record<string, unknown>>;

  const itemsStmt = db.prepare(
    `SELECT si.*, p.sku, p.name AS product_name, p.unit
     FROM stock_request_items si JOIN products p ON p.id = si.product_id WHERE si.request_id = ?`
  );
  res.json({
    requests: rows.map((r) => ({ ...r, items: itemsStmt.all(r.id) })),
  });
});

erpRouter.post('/stock-requests', authenticate, requirePermission('inventory.transfer'), (req, res) => {
  const schema = z.object({
    request_type: z.enum(['issue', 'transfer']),
    from_store_id: z.string().default('store-main'),
    to_store_id: z.string().nullable().optional(),
    department_id: z.string().nullable().optional(),
    project_id: z.string().nullable().optional(),
    received_by_name: z.string().trim().max(120).optional().default(''),
    notes: z.string().trim().max(400).optional().default(''),
    items: z
      .array(
        z.object({
          product_id: z.string().min(1),
          requested_qty: z.number().positive(),
        })
      )
      .min(1),
  });
  const parsed = schema.safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ error: parsed.error.issues[0]?.message });
  if (parsed.data.request_type === 'transfer' && !parsed.data.to_store_id) {
    return res.status(400).json({ error: 'Destination store is required for store-to-store transfers.' });
  }
  if (parsed.data.request_type === 'transfer' && parsed.data.to_store_id === parsed.data.from_store_id) {
    return res.status(400).json({ error: 'Source and destination stores must be different.' });
  }

  const out = withTransaction((db) => {
    const id = newId();
    const prefix = parsed.data.request_type === 'transfer' ? 'TRF' : 'ISS';
    const reqNum = nextSequenceNumber(db, prefix, 'stock_requests', 'request_number');
    const ts = nowIso();
    db.prepare(
      `INSERT INTO stock_requests (id, request_number, request_type, from_store_id, to_store_id, department_id, project_id, status, notes, requested_by, received_by_name, version, device_id, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, 'pending', ?, ?, ?, 1, ?, ?, ?)`
    ).run(
      id,
      reqNum,
      parsed.data.request_type,
      parsed.data.from_store_id,
      parsed.data.to_store_id || null,
      parsed.data.department_id || null,
      parsed.data.project_id || null,
      parsed.data.notes,
      req.user!.id,
      parsed.data.received_by_name,
      req.user!.device_id,
      ts,
      ts
    );
    const ins = db.prepare(
      `INSERT INTO stock_request_items (id, request_id, product_id, requested_qty, issued_qty) VALUES (?, ?, ?, ?, 0)`
    );
    for (const i of parsed.data.items) {
      ins.run(newId(), id, i.product_id, i.requested_qty);
    }
    writeAuditLog(db, {
      userId: req.user!.id,
      userName: req.user!.full_name,
      userRole: req.user!.role,
      deviceId: req.user!.device_id,
      action: 'STOCK_REQUEST_CREATED',
      module: 'Stock Issue',
      recordId: id,
      newValue: { request_number: reqNum, type: parsed.data.request_type },
    });
    enqueueSyncEvent(db, {
      entityType: 'stock_requests',
      entityId: id,
      operation: 'create',
      payload: { request_number: reqNum, type: parsed.data.request_type },
    });
    return { id, request_number: reqNum };
  });
  res.status(201).json(out);
});

erpRouter.post('/stock-requests/:id/action', authenticate, (req, res) => {
  const schema = z.object({ action: z.enum(['approve', 'reject', 'issue']) });
  const parsed = schema.safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ error: 'Invalid action.' });
  const { action } = parsed.data;

  if ((action === 'approve' || action === 'reject') && !hasPermission(req.user!, 'inventory.approve_issue')) {
    return res.status(403).json({ error: 'Missing permission: inventory.approve_issue' });
  }
  if (action === 'issue' && !hasPermission(req.user!, 'inventory.transfer')) {
    return res.status(403).json({ error: 'Missing permission: inventory.transfer' });
  }

  try {
    withTransaction((db) => {
      const sr = db.prepare(`SELECT * FROM stock_requests WHERE id = ?`).get(req.params.id) as
        | {
            id: string;
            request_number: string;
            request_type: 'issue' | 'transfer';
            from_store_id: string;
            to_store_id: string | null;
            status: string;
          }
        | undefined;
      if (!sr) throw new Error('Stock request not found.');
      const ts = nowIso();

      if (action === 'approve') {
        if (sr.status !== 'pending') throw new Error('Only pending requests can be approved.');
        db.prepare(`UPDATE stock_requests SET status = 'approved', approved_by = ?, updated_at = ? WHERE id = ?`).run(
          req.user!.id,
          ts,
          sr.id
        );
      } else if (action === 'reject') {
        if (sr.status !== 'pending') throw new Error('Only pending requests can be rejected.');
        db.prepare(`UPDATE stock_requests SET status = 'rejected', updated_at = ? WHERE id = ?`).run(ts, sr.id);
      } else if (action === 'issue') {
        const settings = db
          .prepare(`SELECT require_stock_issue_approval, allow_negative_stock FROM company_settings WHERE id = 1`)
          .get() as { require_stock_issue_approval: number; allow_negative_stock: number };
        if (settings.require_stock_issue_approval === 1 && sr.status !== 'approved') {
          throw new Error('Stock issue requires approval before stock can be deducted.');
        }
        if (sr.status === 'issued') throw new Error('Already issued. Duplicate deduction prevented.');

        const items = db
          .prepare(`SELECT * FROM stock_request_items WHERE request_id = ?`)
          .all(sr.id) as Array<{ id: string; product_id: string; requested_qty: number }>;

        for (const item of items) {
          ensureInventoryRow(db, sr.from_store_id, item.product_id);
          const cur = db
            .prepare(`SELECT available_stock FROM inventory_balances WHERE store_id = ? AND product_id = ?`)
            .get(sr.from_store_id, item.product_id) as { available_stock: number };
          const nextFrom = cur.available_stock - item.requested_qty;
          if (nextFrom < 0 && settings.allow_negative_stock !== 1) {
            throw new Error(`Insufficient stock for product ${item.product_id} (available: ${cur.available_stock}).`);
          }

          if (sr.request_type === 'transfer' && sr.to_store_id) {
            db.prepare(
              `UPDATE inventory_balances
               SET transferred_out = transferred_out + ?, available_stock = available_stock - ?, updated_at = ?
               WHERE store_id = ? AND product_id = ?`
            ).run(item.requested_qty, item.requested_qty, ts, sr.from_store_id, item.product_id);
            ensureInventoryRow(db, sr.to_store_id, item.product_id);
            db.prepare(
              `UPDATE inventory_balances
               SET transferred_in = transferred_in + ?, available_stock = available_stock + ?, updated_at = ?
               WHERE store_id = ? AND product_id = ?`
            ).run(item.requested_qty, item.requested_qty, ts, sr.to_store_id, item.product_id);
            const destBal = db
              .prepare(`SELECT available_stock FROM inventory_balances WHERE store_id = ? AND product_id = ?`)
              .get(sr.to_store_id, item.product_id) as { available_stock: number };
            db.prepare(
              `INSERT INTO inventory_ledger (id, store_id, product_id, movement_type, quantity_delta, balance_after, reference_type, reference_id, reference_number, notes, created_by, device_id, created_at)
               VALUES (?, ?, ?, 'transfer_out', ?, ?, 'stock_request', ?, ?, ?, ?, ?, ?)`
            ).run(newId(), sr.from_store_id, item.product_id, -item.requested_qty, nextFrom, sr.id, sr.request_number, `Transfer to store`, req.user!.id, req.user!.device_id, ts);
            db.prepare(
              `INSERT INTO inventory_ledger (id, store_id, product_id, movement_type, quantity_delta, balance_after, reference_type, reference_id, reference_number, notes, created_by, device_id, created_at)
               VALUES (?, ?, ?, 'transfer_in', ?, ?, 'stock_request', ?, ?, ?, ?, ?, ?)`
            ).run(newId(), sr.to_store_id, item.product_id, item.requested_qty, destBal.available_stock, sr.id, sr.request_number, `Transfer from store`, req.user!.id, req.user!.device_id, ts);
          } else {
            db.prepare(
              `UPDATE inventory_balances
               SET issued_stock = issued_stock + ?, available_stock = available_stock - ?, updated_at = ?
               WHERE store_id = ? AND product_id = ?`
            ).run(item.requested_qty, item.requested_qty, ts, sr.from_store_id, item.product_id);
            db.prepare(
              `INSERT INTO inventory_ledger (id, store_id, product_id, movement_type, quantity_delta, balance_after, reference_type, reference_id, reference_number, notes, created_by, device_id, created_at)
               VALUES (?, ?, ?, 'stock_issue', ?, ?, 'stock_request', ?, ?, ?, ?, ?, ?)`
            ).run(newId(), sr.from_store_id, item.product_id, -item.requested_qty, nextFrom, sr.id, sr.request_number, `Department/Project issue`, req.user!.id, req.user!.device_id, ts);
          }
          db.prepare(`UPDATE stock_request_items SET issued_qty = ? WHERE id = ?`).run(item.requested_qty, item.id);
          checkAndNotifyLowStock(db, sr.from_store_id, item.product_id);
        }
        db.prepare(`UPDATE stock_requests SET status = 'issued', issued_by = ?, updated_at = ? WHERE id = ?`).run(
          req.user!.id,
          ts,
          sr.id
        );
      }

      writeAuditLog(db, {
        userId: req.user!.id,
        userName: req.user!.full_name,
        userRole: req.user!.role,
        deviceId: req.user!.device_id,
        action: `STOCK_REQUEST_${action.toUpperCase()}`,
        module: 'Stock Issue',
        recordId: sr.id,
      });
      enqueueSyncEvent(db, {
        entityType: 'stock_requests',
        entityId: sr.id,
        operation: action === 'issue' ? 'issue' : action === 'approve' ? 'approve' : 'update',
        payload: { action, request_number: sr.request_number },
      });
    });
    res.json({ ok: true });
  } catch (err) {
    res.status(400).json({ error: err instanceof Error ? err.message : 'Stock action failed.' });
  }
});

// --- Comprehensive Reports Endpoint ---
erpRouter.get('/reports/:type', authenticate, requirePermission('reports.view'), (req, res) => {
  const db = getDb();
  const type = req.params.type;
  let rows: unknown[] = [];

  switch (type) {
    case 'current_stock':
      rows = db
        .prepare(
          `SELECT p.sku, p.name, p.unit, st.name AS store, ib.opening_stock, ib.received_stock, ib.issued_stock, ib.adjustments, ib.available_stock, p.min_stock_level,
                  ROUND(ib.available_stock * p.standard_price, 2) AS stock_value
           FROM inventory_balances ib
           JOIN products p ON p.id = ib.product_id
           JOIN stores st ON st.id = ib.store_id
           ORDER BY p.sku`
        )
        .all();
      break;
    case 'low_stock':
      rows = db
        .prepare(
          `SELECT p.sku, p.name, p.unit, p.min_stock_level, COALESCE(SUM(ib.available_stock), 0) AS available_stock,
                  (p.min_stock_level - COALESCE(SUM(ib.available_stock), 0)) AS shortage
           FROM products p LEFT JOIN inventory_balances ib ON ib.product_id = p.id
           WHERE p.min_stock_level > 0
           GROUP BY p.id
           HAVING available_stock <= p.min_stock_level`
        )
        .all();
      break;
    case 'purchase_orders':
    case 'pending_orders':
    case 'partial_orders':
    case 'full_orders': {
      const filterMap: Record<string, string> = {
        purchase_orders: '',
        pending_orders: `WHERE po.status IN ('submitted','approved','partially_received')`,
        partial_orders: `WHERE po.status = 'partially_received'`,
        full_orders: `WHERE po.status = 'fully_received'`,
      };
      rows = db
        .prepare(
          `SELECT po.po_number, po.order_date, s.name AS supplier, COALESCE(d.name,'-') AS department, COALESCE(pr.name,'-') AS project,
                  po.total_amount, po.status,
                  COALESCE((SELECT SUM(py.amount) FROM payments py WHERE py.po_id = po.id AND py.payment_status = 'completed'), 0) AS paid_amount
           FROM purchase_orders po
           JOIN suppliers s ON s.id = po.supplier_id
           LEFT JOIN departments d ON d.id = po.department_id
           LEFT JOIN projects pr ON pr.id = po.project_id
           ${filterMap[type]}
           ORDER BY po.created_at DESC`
        )
        .all();
      break;
    }
    case 'grn_history':
      rows = db
        .prepare(
          `SELECT g.grn_number, g.received_date, po.po_number, s.name AS supplier, g.delivery_note_ref, g.invoice_ref, g.status, u.full_name AS received_by
           FROM goods_receipts g
           JOIN purchase_orders po ON po.id = g.po_id
           JOIN suppliers s ON s.id = po.supplier_id
           LEFT JOIN users u ON u.id = g.received_by
           ORDER BY g.created_at DESC`
        )
        .all();
      break;
    case 'supplier_balances':
      rows = db
        .prepare(
          `SELECT s.supplier_code, s.name, s.payment_terms,
                  COALESCE((SELECT SUM(po.total_amount) FROM purchase_orders po WHERE po.supplier_id = s.id AND po.status IN ('approved','partially_received','fully_received','closed')), 0) AS total_orders,
                  COALESCE((SELECT SUM(py.amount) FROM payments py WHERE py.supplier_id = s.id AND py.payment_status = 'completed'), 0) AS total_paid,
                  MAX(0, COALESCE((SELECT SUM(po.total_amount) FROM purchase_orders po WHERE po.supplier_id = s.id AND po.status IN ('approved','partially_received','fully_received','closed')), 0) -
                         COALESCE((SELECT SUM(py.amount) FROM payments py WHERE py.supplier_id = s.id AND py.payment_status = 'completed'), 0)) AS outstanding_balance
           FROM suppliers s ORDER BY s.name`
        )
        .all();
      break;
    case 'payments':
      rows = db
        .prepare(
          `SELECT py.payment_number, py.payment_date, po.po_number, s.name AS supplier, py.amount, py.method, py.transaction_ref, py.approval_status, py.payment_status
           FROM payments py
           JOIN purchase_orders po ON po.id = py.po_id
           JOIN suppliers s ON s.id = py.supplier_id
           ORDER BY py.created_at DESC`
        )
        .all();
      break;
    case 'department_stock':
      rows = db
        .prepare(
          `SELECT COALESCE(d.name,'Unassigned') AS department, p.sku, p.name AS product, SUM(sri.issued_qty) AS total_issued
           FROM stock_requests sr
           JOIN stock_request_items sri ON sri.request_id = sr.id
           JOIN products p ON p.id = sri.product_id
           LEFT JOIN departments d ON d.id = sr.department_id
           WHERE sr.status = 'issued' AND sr.request_type = 'issue'
           GROUP BY d.id, p.id`
        )
        .all();
      break;
    case 'project_stock':
      rows = db
        .prepare(
          `SELECT COALESCE(pr.name,'Unassigned') AS project, p.sku, p.name AS product, SUM(sri.issued_qty) AS total_issued
           FROM stock_requests sr
           JOIN stock_request_items sri ON sri.request_id = sr.id
           JOIN products p ON p.id = sri.product_id
           LEFT JOIN projects pr ON pr.id = sr.project_id
           WHERE sr.status = 'issued' AND sr.request_type = 'issue'
           GROUP BY pr.id, p.id`
        )
        .all();
      break;
    case 'stock_movement':
      rows = db
        .prepare(
          `SELECT l.created_at, p.sku, p.name AS product, st.name AS store, l.movement_type, l.quantity_delta, l.balance_after, l.reference_number, u.full_name AS actor
           FROM inventory_ledger l
           JOIN products p ON p.id = l.product_id
           JOIN stores st ON st.id = l.store_id
           LEFT JOIN users u ON u.id = l.created_by
           ORDER BY l.created_at DESC LIMIT 500`
        )
        .all();
      break;
    case 'user_activity':
      rows = db
        .prepare(
          `SELECT created_at, user_name, user_role, device_id, module, action, record_id
           FROM audit_logs ORDER BY created_at DESC LIMIT 500`
        )
        .all();
      break;
    default:
      return res.status(400).json({ error: `Unknown report type: ${type}` });
  }
  res.json({ type, rows, generated_at: nowIso() });
});
