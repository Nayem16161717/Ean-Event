import React, { useEffect, useState, useCallback } from 'react';
import { Plus, Trash2, Upload, Eye } from 'lucide-react';
import { api, makeIdempotencyKey, uploadAttachmentFile } from '../lib/api';
import { formatDate, formatMoney, t } from '../lib/i18n';
import type {
  AuthUser,
  Department,
  GoodsReceipt,
  Language,
  Product,
  Project,
  PurchaseOrder,
  StoreLocation,
  Supplier,
} from '../shared/types';
import {
  Button,
  EmptyState,
  Field,
  Input,
  Modal,
  SectionHeader,
  Select,
  StatusText,
  Surface,
  TableShell,
  Td,
  Textarea,
  Th,
} from '../components/ui';

export function PurchaseOrdersView({
  user,
  lang,
  currency,
  notify,
}: {
  user: AuthUser;
  lang: Language;
  currency: string;
  notify: (type: 'success' | 'error' | 'info', text: string) => void;
}) {
  const can = (p: string) => user.role === 'super_admin' || user.permissions.includes(p);
  const [pos, setPos] = useState<PurchaseOrder[]>([]);
  const [statusFilter, setStatusFilter] = useState('all');
  const [suppliers, setSuppliers] = useState<Supplier[]>([]);
  const [products, setProducts] = useState<Product[]>([]);
  const [departments, setDepartments] = useState<Department[]>([]);
  const [projects, setProjects] = useState<Project[]>([]);
  const [stores, setStores] = useState<StoreLocation[]>([]);

  const [createOpen, setCreateOpen] = useState(false);
  const [detailPo, setDetailPo] = useState<PurchaseOrder | null>(null);

  // PO Creation Form — strictly selects products from catalog!
  const [supplierId, setSupplierId] = useState('');
  const [deptId, setDeptId] = useState('');
  const [projId, setProjId] = useState('');
  const [storeId, setStoreId] = useState('store-main');
  const [orderDate, setOrderDate] = useState(new Date().toISOString().slice(0, 10));
  const [notes, setNotes] = useState('');
  const [submitNow, setSubmitNow] = useState(true);
  const [lines, setLines] = useState<Array<{ product_id: string; quantity: string; unit_price: string }>>([]);

  const load = useCallback(async () => {
    try {
      const [poRes, supRes, prodRes, deptRes, prjRes, stRes] = await Promise.all([
        api<{ purchase_orders: PurchaseOrder[] }>(`/purchase-orders?status=${statusFilter}`),
        api<{ suppliers: Supplier[] }>('/suppliers'),
        api<{ products: Product[] }>('/products?status=active'),
        can('org.view') ? api<{ departments: Department[] }>('/org/departments') : Promise.resolve({ departments: [] }),
        can('org.view') ? api<{ projects: Project[] }>('/org/projects') : Promise.resolve({ projects: [] }),
        api<{ stores: StoreLocation[] }>('/org/stores'),
      ]);
      setPos(poRes.purchase_orders);
      setSuppliers(supRes.suppliers);
      setProducts(prodRes.products);
      setDepartments(deptRes.departments);
      setProjects(prjRes.projects);
      setStores(stRes.stores);
    } catch (err) {
      notify('error', err instanceof Error ? err.message : 'Failed to load purchase orders.');
    }
  }, [statusFilter]);

  useEffect(() => {
    load();
  }, [load]);

  function openCreate() {
    setSupplierId(suppliers[0]?.id || '');
    setDeptId('');
    setProjId('');
    setStoreId(stores[0]?.id || 'store-main');
    setOrderDate(new Date().toISOString().slice(0, 10));
    setNotes('');
    setSubmitNow(true);
    setLines(
      products[0]
        ? [{ product_id: products[0].id, quantity: '1', unit_price: String(products[0].standard_price) }]
        : []
    );
    setCreateOpen(true);
  }

  function addLine() {
    const p = products[0];
    if (!p) return;
    setLines((prev) => [...prev, { product_id: p.id, quantity: '1', unit_price: String(p.standard_price) }]);
  }

  function updateLineProduct(idx: number, prodId: string) {
    const p = products.find((x) => x.id === prodId);
    setLines((prev) =>
      prev.map((l, i) =>
        i === idx
          ? { product_id: prodId, quantity: l.quantity, unit_price: p ? String(p.standard_price) : l.unit_price }
          : l
      )
    );
  }

  async function handleCreatePO(e: React.FormEvent) {
    e.preventDefault();
    if (lines.length === 0) {
      notify('error', 'Add at least one catalog product.');
      return;
    }
    try {
      const res = await api<{ po_number: string }>('/purchase-orders', {
        method: 'POST',
        body: JSON.stringify({
          supplier_id: supplierId,
          department_id: deptId || null,
          project_id: projId || null,
          store_id: storeId,
          order_date: orderDate,
          notes,
          submit_immediately: submitNow,
          items: lines.map((l) => ({
            product_id: l.product_id,
            quantity: Number(l.quantity),
            unit_price: Number(l.unit_price),
          })),
        }),
      });
      notify('success', `Purchase order ${res.po_number} created. Inventory is unchanged until confirmed GRN.`);
      setCreateOpen(false);
      load();
    } catch (err) {
      notify('error', err instanceof Error ? err.message : 'Failed to create PO.');
    }
  }

  async function runAction(poId: string, action: 'submit' | 'approve' | 'reject' | 'cancel' | 'close') {
    try {
      await api(`/purchase-orders/${poId}/action`, {
        method: 'POST',
        body: JSON.stringify({ action }),
      });
      notify('success', `Purchase order ${action} completed.`);
      setDetailPo(null);
      load();
    } catch (err) {
      notify('error', err instanceof Error ? err.message : 'Action failed.');
    }
  }

  const grandTotal = lines.reduce((sum, l) => sum + Number(l.quantity || 0) * Number(l.unit_price || 0), 0);

  return (
    <div className="space-y-5">
      <SectionHeader
        title={t(lang, 'navPOs')}
        subtitle={
          lang === 'en'
            ? 'Select products directly from the catalog. Purchase orders never increase stock directly.'
            : 'اختر المنتجات مباشرة من الكتالوج. أوامر الشراء لا تزيد المخزون تلقائياً.'
        }
        action={
          can('po.create') ? (
            <Button variant="primary" size="sm" onClick={openCreate} disabled={suppliers.length === 0 || products.length === 0}>
              <Plus className="w-4 h-4" />
              <span>{lang === 'en' ? 'New Purchase Order' : 'أمر شراء جديد'}</span>
            </Button>
          ) : undefined
        }
      />

      {can('po.create') && (suppliers.length === 0 || products.length === 0) && (
        <div className="p-3.5 rounded-md border border-amber-200 bg-amber-50 text-xs text-amber-800">
          {lang === 'en'
            ? 'Add at least one Supplier and one active Product in the catalog before creating a Purchase Order.'
            : 'أضف مورداً واحداً ومنتجاً نشطاً واحداً على الأقل قبل إنشاء أمر شراء.'}
        </div>
      )}

      <Surface className="overflow-hidden">
        <div className="p-4 border-b border-slate-200 overflow-x-auto">
          <div className="inline-flex items-center gap-1 p-1 bg-slate-100 rounded-md">
            {['all', 'draft', 'submitted', 'approved', 'partially_received', 'fully_received', 'closed', 'rejected', 'cancelled'].map((s) => (
              <button
                key={s}
                onClick={() => setStatusFilter(s)}
                className={`px-2.5 py-1 text-xs font-medium rounded whitespace-nowrap cursor-pointer ${
                  statusFilter === s ? 'bg-white text-slate-900 shadow-xs' : 'text-slate-600 hover:text-slate-900'
                }`}
              >
                {s.replace(/_/g, ' ').replace(/\b\w/g, (c) => c.toUpperCase())}
              </button>
            ))}
          </div>
        </div>

        {pos.length === 0 ? (
          <EmptyState
            title={lang === 'en' ? 'No purchase orders found' : 'لا توجد أوامر شراء'}
            description={lang === 'en' ? 'Workflow: Draft → Submitted → Approved → Partially Received → Fully Received → Closed.' : 'المسار: مسودة ← مرسل ← معتمد ← مستلم جزئياً ← مستلم بالكامل ← مغلق.'}
          />
        ) : (
          <TableShell>
            <thead>
              <tr>
                <Th>PO #</Th>
                <Th>{t(lang, 'date')}</Th>
                <Th>{t(lang, 'supplier')}</Th>
                <Th>{t(lang, 'department')}</Th>
                <Th align="end">{t(lang, 'total')}</Th>
                <Th align="end">{lang === 'en' ? 'Paid' : 'المدفوع'}</Th>
                <Th>{t(lang, 'status')}</Th>
                <Th align="end">{t(lang, 'actions')}</Th>
              </tr>
            </thead>
            <tbody>
              {pos.map((po) => (
                <tr key={po.id} className="hover:bg-slate-50">
                  <Td className="font-mono text-xs font-medium text-slate-900">{po.po_number}</Td>
                  <Td className="text-xs text-slate-500 tabular-nums">{formatDate(po.order_date)}</Td>
                  <Td className="font-medium text-slate-900">{po.supplier_name}</Td>
                  <Td className="text-xs text-slate-600">{po.department_name || '—'}</Td>
                  <Td align="end" className="font-mono tabular-nums text-xs">{formatMoney(po.total_amount, currency)}</Td>
                  <Td align="end" className="font-mono tabular-nums text-xs text-emerald-700">{formatMoney(po.paid_amount || 0, currency)}</Td>
                  <Td><StatusText status={po.status} /></Td>
                  <Td align="end">
                    <div className="flex items-center justify-end gap-1">
                      <Button variant="ghost" size="sm" onClick={() => setDetailPo(po)}>
                        <Eye className="w-3.5 h-3.5" />
                      </Button>
                      {po.status === 'draft' && can('po.create') && (
                        <Button variant="secondary" size="sm" onClick={() => runAction(po.id, 'submit')}>Submit</Button>
                      )}
                      {(po.status === 'submitted' || po.status === 'draft') && can('po.approve') && (
                        <Button variant="primary" size="sm" onClick={() => runAction(po.id, 'approve')}>
                          {t(lang, 'approve')}
                        </Button>
                      )}
                    </div>
                  </Td>
                </tr>
              ))}
            </tbody>
          </TableShell>
        )}
      </Surface>

      {/* Create PO Modal */}
      <Modal open={createOpen} onClose={() => setCreateOpen(false)} title="Create Purchase Order" subtitle="Prices are snapshotted from the product catalog at order time." width="max-w-3xl">
        <form onSubmit={handleCreatePO} className="space-y-4">
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-4">
            <Field label={t(lang, 'supplier')} required>
              <Select value={supplierId} onChange={(e) => setSupplierId(e.target.value)} required>
                {suppliers.map((s) => (
                  <option key={s.id} value={s.id}>{s.name} ({s.supplier_code})</option>
                ))}
              </Select>
            </Field>
            <Field label={t(lang, 'date')} required>
              <Input type="date" value={orderDate} onChange={(e) => setOrderDate(e.target.value)} required />
            </Field>
            <Field label={t(lang, 'store')} required>
              <Select value={storeId} onChange={(e) => setStoreId(e.target.value)} required>
                {stores.map((s) => (
                  <option key={s.id} value={s.id}>{s.name}</option>
                ))}
              </Select>
            </Field>
            <Field label={t(lang, 'department')}>
              <Select value={deptId} onChange={(e) => setDeptId(e.target.value)}>
                <option value="">None</option>
                {departments.map((d) => <option key={d.id} value={d.id}>{d.name}</option>)}
              </Select>
            </Field>
            <Field label={t(lang, 'project')}>
              <Select value={projId} onChange={(e) => setProjId(e.target.value)}>
                <option value="">None</option>
                {projects.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
              </Select>
            </Field>
          </div>

          <div className="border-t border-slate-200 pt-4 space-y-3">
            <div className="flex items-center justify-between">
              <span className="text-xs font-semibold text-slate-800">Line Items (Catalog Products)</span>
              <Button variant="secondary" size="sm" onClick={addLine}>
                <Plus className="w-3.5 h-3.5" /> Add Row
              </Button>
            </div>
            {lines.map((line, idx) => (
              <div key={idx} className="grid grid-cols-12 gap-2 items-end">
                <div className="col-span-6">
                  <Field label={idx === 0 ? 'Catalog Product' : ''}>
                    <Select value={line.product_id} onChange={(e) => updateLineProduct(idx, e.target.value)}>
                      {products.map((p) => (
                        <option key={p.id} value={p.id}>
                          {p.sku} — {p.name} ({p.unit})
                        </option>
                      ))}
                    </Select>
                  </Field>
                </div>
                <div className="col-span-2">
                  <Field label={idx === 0 ? 'Qty' : ''}>
                    <Input
                      type="number"
                      step="0.01"
                      min="0.01"
                      value={line.quantity}
                      onChange={(e) => setLines((prev) => prev.map((x, i) => (i === idx ? { ...x, quantity: e.target.value } : x)))}
                      required
                    />
                  </Field>
                </div>
                <div className="col-span-3">
                  <Field label={idx === 0 ? `Unit Price (${currency})` : ''}>
                    <Input
                      type="number"
                      step="0.01"
                      min="0"
                      value={line.unit_price}
                      onChange={(e) => setLines((prev) => prev.map((x, i) => (i === idx ? { ...x, unit_price: e.target.value } : x)))}
                      required
                    />
                  </Field>
                </div>
                <div className="col-span-1 pb-2 flex justify-end">
                  <button
                    type="button"
                    onClick={() => setLines((prev) => prev.filter((_, i) => i !== idx))}
                    className="text-slate-400 hover:text-red-600 cursor-pointer"
                  >
                    <Trash2 className="w-4 h-4" />
                  </button>
                </div>
              </div>
            ))}
            <div className="flex justify-end pt-2 border-t border-slate-100">
              <div className="text-end">
                <span className="text-xs text-slate-500">Order Total</span>
                <div className="font-mono tabular-nums text-lg font-semibold text-slate-900">
                  {formatMoney(grandTotal, currency)}
                </div>
              </div>
            </div>
          </div>

          <Field label={t(lang, 'notes')}>
            <Textarea value={notes} onChange={(e) => setNotes(e.target.value)} />
          </Field>

          <label className="flex items-center gap-2 text-xs text-slate-700 cursor-pointer">
            <input type="checkbox" checked={submitNow} onChange={(e) => setSubmitNow(e.target.checked)} />
            <span>Submit immediately for approval (uncheck to save as Draft)</span>
          </label>

          <div className="flex justify-end gap-2 pt-2">
            <Button variant="secondary" onClick={() => setCreateOpen(false)}>{t(lang, 'cancel')}</Button>
            <Button type="submit" variant="primary">Create PO</Button>
          </div>
        </form>
      </Modal>

      {/* PO Detail Modal */}
      <Modal
        open={Boolean(detailPo)}
        onClose={() => setDetailPo(null)}
        title={detailPo ? `${detailPo.po_number} — ${detailPo.supplier_name}` : ''}
        width="max-w-3xl"
      >
        {detailPo && (
          <div className="space-y-5">
            <div className="grid grid-cols-2 sm:grid-cols-4 gap-4 text-xs pb-4 border-b border-slate-200">
              <div><span className="text-slate-500 block">Status</span><StatusText status={detailPo.status} /></div>
              <div><span className="text-slate-500 block">Order Date</span><span className="font-mono">{formatDate(detailPo.order_date)}</span></div>
              <div><span className="text-slate-500 block">Total</span><span className="font-mono font-semibold">{formatMoney(detailPo.total_amount, currency)}</span></div>
              <div><span className="text-slate-500 block">Outstanding</span><span className="font-mono font-semibold text-amber-700">{formatMoney(detailPo.outstanding_amount || 0, currency)}</span></div>
            </div>

            <TableShell>
              <thead>
                <tr>
                  <Th>SKU</Th>
                  <Th>Product</Th>
                  <Th align="end">Ordered</Th>
                  <Th align="end">Received</Th>
                  <Th align="end">Remaining</Th>
                  <Th align="end">Frozen Price</Th>
                  <Th align="end">Line Total</Th>
                </tr>
              </thead>
              <tbody>
                {(detailPo.items || []).map((item) => (
                  <tr key={item.id}>
                    <Td className="font-mono text-xs">{item.sku}</Td>
                    <Td>{item.product_name}</Td>
                    <Td align="end" className="font-mono tabular-nums text-xs">{item.quantity} {item.unit}</Td>
                    <Td align="end" className="font-mono tabular-nums text-xs text-emerald-700">{item.received_qty}</Td>
                    <Td align="end" className="font-mono tabular-nums text-xs font-medium">{Math.max(0, item.quantity - item.received_qty)}</Td>
                    <Td align="end" className="font-mono tabular-nums text-xs">{formatMoney(item.unit_price, currency)}</Td>
                    <Td align="end" className="font-mono tabular-nums text-xs">{formatMoney(item.line_total, currency)}</Td>
                  </tr>
                ))}
              </tbody>
            </TableShell>

            <div className="flex flex-wrap items-center justify-between gap-2 pt-3 border-t border-slate-200">
              <div className="text-xs text-slate-500">
                Created by {detailPo.created_by_name}
                {detailPo.approved_by_name ? ` · Approved by ${detailPo.approved_by_name}` : ''}
              </div>
              <div className="flex flex-wrap gap-2">
                {detailPo.status === 'submitted' && can('po.approve') && (
                  <>
                    <Button variant="danger" size="sm" onClick={() => runAction(detailPo.id, 'reject')}>Reject</Button>
                    <Button variant="primary" size="sm" onClick={() => runAction(detailPo.id, 'approve')}>Approve PO</Button>
                  </>
                )}
                {['draft', 'submitted', 'approved'].includes(detailPo.status) && can('po.cancel') && (
                  <Button variant="secondary" size="sm" onClick={() => runAction(detailPo.id, 'cancel')}>Cancel PO</Button>
                )}
                {['fully_received', 'partially_received'].includes(detailPo.status) && can('po.cancel') && (
                  <Button variant="secondary" size="sm" onClick={() => runAction(detailPo.id, 'close')}>Close PO</Button>
                )}
              </div>
            </div>
          </div>
        )}
      </Modal>
    </div>
  );
}

export function GrnView({
  user,
  lang,
  notify,
}: {
  user: AuthUser;
  lang: Language;
  notify: (type: 'success' | 'error' | 'info', text: string) => void;
}) {
  const can = (p: string) => user.role === 'super_admin' || user.permissions.includes(p);
  const [grns, setGrns] = useState<GoodsReceipt[]>([]);
  const [eligiblePOs, setEligiblePOs] = useState<PurchaseOrder[]>([]);
  const [createOpen, setCreateOpen] = useState(false);
  const [selectedPoId, setSelectedPoId] = useState('');
  const [deliveryNote, setDeliveryNote] = useState('');
  const [invoiceRef, setInvoiceRef] = useState('');
  const [attachment, setAttachment] = useState<{ filename: string; url: string } | null>(null);
  const [notes, setNotes] = useState('');
  const [idempotencyKey, setIdempotencyKey] = useState('');
  const [confirmNow, setConfirmNow] = useState(true);
  const [qtyMap, setQtyMap] = useState<Record<string, { recv: string; dmg: string; rej: string }>>({});
  const [reverseTarget, setReverseTarget] = useState<GoodsReceipt | null>(null);
  const [reverseReason, setReverseReason] = useState('');

  const load = useCallback(async () => {
    try {
      const [gRes, pRes] = await Promise.all([
        api<{ grns: GoodsReceipt[] }>('/grn'),
        api<{ purchase_orders: PurchaseOrder[] }>('/purchase-orders'),
      ]);
      setGrns(gRes.grns);
      setEligiblePOs(pRes.purchase_orders.filter((po) => ['approved', 'partially_received'].includes(po.status)));
    } catch (err) {
      notify('error', err instanceof Error ? err.message : 'Failed to load GRNs.');
    }
  }, []);

  useEffect(() => {
    load();
  }, [load]);

  function openReceive() {
    const first = eligiblePOs[0];
    setSelectedPoId(first?.id || '');
    setDeliveryNote('');
    setInvoiceRef('');
    setAttachment(null);
    setNotes('');
    setIdempotencyKey(makeIdempotencyKey('grn'));
    setConfirmNow(can('grn.approve'));
    const initialMap: Record<string, { recv: string; dmg: string; rej: string }> = {};
    if (first?.items) {
      for (const item of first.items) {
        const rem = Math.max(0, item.quantity - item.received_qty);
        initialMap[item.id] = { recv: String(rem), dmg: '0', rej: '0' };
      }
    }
    setQtyMap(initialMap);
    setCreateOpen(true);
  }

  function handleSelectPo(poId: string) {
    setSelectedPoId(poId);
    const po = eligiblePOs.find((p) => p.id === poId);
    const nextMap: Record<string, { recv: string; dmg: string; rej: string }> = {};
    for (const item of po?.items || []) {
      const rem = Math.max(0, item.quantity - item.received_qty);
      nextMap[item.id] = { recv: String(rem), dmg: '0', rej: '0' };
    }
    setQtyMap(nextMap);
  }

  async function handleFile(file: File | undefined) {
    if (!file) return;
    try {
      const uploaded = await uploadAttachmentFile(file);
      setAttachment(uploaded);
      notify('success', `Attached ${uploaded.filename}`);
    } catch (err) {
      notify('error', err instanceof Error ? err.message : 'Upload failed.');
    }
  }

  async function handleSubmitGrn(e: React.FormEvent) {
    e.preventDefault();
    const po = eligiblePOs.find((p) => p.id === selectedPoId);
    if (!po?.items) return;
    try {
      const res = await api<{ grn_number: string; grn_status: string }>('/grn', {
        method: 'POST',
        body: JSON.stringify({
          po_id: selectedPoId,
          delivery_note_ref: deliveryNote,
          invoice_ref: invoiceRef,
          attachment_name: attachment?.filename || '',
          attachment_url: attachment?.url || '',
          notes,
          idempotency_key: idempotencyKey,
          confirm_now: confirmNow,
          items: po.items.map((item) => ({
            po_item_id: item.id,
            received_qty: Number(qtyMap[item.id]?.recv || 0),
            damaged_qty: Number(qtyMap[item.id]?.dmg || 0),
            rejected_qty: Number(qtyMap[item.id]?.rej || 0),
          })),
        }),
      });
      notify(
        'success',
        `${res.grn_number} (${res.grn_status}). ${res.grn_status === 'confirmed' ? 'Main Store inventory increased atomically.' : 'Awaiting confirmation.'}`
      );
      setCreateOpen(false);
      load();
    } catch (err) {
      notify('error', err instanceof Error ? err.message : 'GRN submission failed.');
    }
  }

  async function handleConfirmDraft(grnId: string) {
    try {
      await api(`/grn/${grnId}/confirm`, { method: 'POST' });
      notify('success', 'GRN confirmed and inventory updated.');
      load();
    } catch (err) {
      notify('error', err instanceof Error ? err.message : 'Confirmation failed.');
    }
  }

  async function handleReverse(e: React.FormEvent) {
    e.preventDefault();
    if (!reverseTarget) return;
    try {
      await api(`/grn/${reverseTarget.id}/reverse`, {
        method: 'POST',
        body: JSON.stringify({ reason: reverseReason }),
      });
      notify('success', `${reverseTarget.grn_number} reversed and logged in audit trail.`);
      setReverseTarget(null);
      setReverseReason('');
      load();
    } catch (err) {
      notify('error', err instanceof Error ? err.message : 'Reversal failed.');
    }
  }

  const activePo = eligiblePOs.find((p) => p.id === selectedPoId);

  return (
    <div className="space-y-5">
      <SectionHeader
        title={t(lang, 'navGRN')}
        subtitle={
          lang === 'en'
            ? 'Supports partial deliveries, damaged/rejected tracking, and duplicate-GRN prevention. Inventory increases ONLY on confirmed GRN.'
            : 'يدعم الاستلام الجزئي وتتبع التالف والمرفوض ومنع تكرار السندات. يزيد المخزون فقط عند تأكيد السند.'
        }
        action={
          can('grn.receive') ? (
            <Button variant="primary" size="sm" onClick={openReceive} disabled={eligiblePOs.length === 0}>
              <Plus className="w-4 h-4" />
              <span>{lang === 'en' ? 'Receive Goods (New GRN)' : 'استلام بضائع (GRN جديد)'}</span>
            </Button>
          ) : undefined
        }
      />

      <Surface className="overflow-hidden">
        {grns.length === 0 ? (
          <EmptyState
            title={lang === 'en' ? 'No Goods Received Notes recorded' : 'لا توجد سندات استلام بضائع'}
            description={lang === 'en' ? 'Approve a Purchase Order first, then record partial or full delivery here.' : 'اعتمد أمر شراء أولاً ثم سجل الاستلام الجزئي أو الكلي هنا.'}
          />
        ) : (
          <TableShell>
            <thead>
              <tr>
                <Th>GRN #</Th>
                <Th>PO #</Th>
                <Th>{t(lang, 'supplier')}</Th>
                <Th>{t(lang, 'date')}</Th>
                <Th>{lang === 'en' ? 'Delivery / Invoice Ref' : 'المرجع'}</Th>
                <Th>{lang === 'en' ? 'Received By' : 'المستلم'}</Th>
                <Th>{t(lang, 'status')}</Th>
                <Th align="end">{t(lang, 'actions')}</Th>
              </tr>
            </thead>
            <tbody>
              {grns.map((g) => (
                <tr key={g.id} className="hover:bg-slate-50">
                  <Td className="font-mono text-xs font-medium text-slate-900">{g.grn_number}</Td>
                  <Td className="font-mono text-xs">{g.po_number}</Td>
                  <Td>{g.supplier_name}</Td>
                  <Td className="text-xs text-slate-500 tabular-nums">{formatDate(g.received_date)}</Td>
                  <Td className="text-xs text-slate-600">
                    {g.delivery_note_ref || g.invoice_ref || '—'}
                    {g.attachment_url && (
                      <a href={g.attachment_url} target="_blank" rel="noreferrer" className="ms-2 text-blue-700 hover:underline">
                        Attachment
                      </a>
                    )}
                  </Td>
                  <Td className="text-xs text-slate-600">{g.received_by_name}</Td>
                  <Td><StatusText status={g.status} /></Td>
                  <Td align="end">
                    <div className="flex items-center justify-end gap-1">
                      {g.status === 'draft' && can('grn.approve') && (
                        <Button variant="primary" size="sm" onClick={() => handleConfirmDraft(g.id)}>Confirm</Button>
                      )}
                      {g.status === 'confirmed' && can('grn.reverse') && (
                        <Button variant="ghost" size="sm" className="text-red-600" onClick={() => setReverseTarget(g)}>Reverse</Button>
                      )}
                    </div>
                  </Td>
                </tr>
              ))}
            </tbody>
          </TableShell>
        )}
      </Surface>

      {/* Receive Goods Modal */}
      <Modal open={createOpen} onClose={() => setCreateOpen(false)} title="Record Goods Received Note (GRN)" width="max-w-3xl">
        <form onSubmit={handleSubmitGrn} className="space-y-4">
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
            <Field label="Approved Purchase Order" required>
              <Select value={selectedPoId} onChange={(e) => handleSelectPo(e.target.value)} required>
                {eligiblePOs.map((po) => (
                  <option key={po.id} value={po.id}>
                    {po.po_number} — {po.supplier_name} ({po.status.replace('_', ' ')})
                  </option>
                ))}
              </Select>
            </Field>
            <Field label="Delivery Note Ref">
              <Input value={deliveryNote} onChange={(e) => setDeliveryNote(e.target.value)} />
            </Field>
            <Field label="Supplier Invoice Ref">
              <Input value={invoiceRef} onChange={(e) => setInvoiceRef(e.target.value)} />
            </Field>
            <Field label="Upload Delivery Note / Invoice">
              <label className="inline-flex items-center gap-2 px-3 py-2 text-xs font-medium border border-slate-300 rounded-md bg-white hover:bg-slate-50 cursor-pointer">
                <Upload className="w-3.5 h-3.5" />
                <span>{attachment ? attachment.filename : 'Attach PDF / Image'}</span>
                <input type="file" accept="application/pdf,image/png,image/jpeg" className="sr-only" onChange={(e) => handleFile(e.target.files?.[0])} />
              </label>
            </Field>
          </div>

          {activePo?.items && (
            <TableShell className="border border-slate-200 rounded-md">
              <thead>
                <tr>
                  <Th>Product</Th>
                  <Th align="end">Ordered</Th>
                  <Th align="end">Prev Recv</Th>
                  <Th align="end">Remaining</Th>
                  <Th align="end">Accept Now</Th>
                  <Th align="end">Damaged</Th>
                  <Th align="end">Rejected</Th>
                </tr>
              </thead>
              <tbody>
                {activePo.items.map((item) => {
                  const rem = Math.max(0, item.quantity - item.received_qty);
                  const entry = qtyMap[item.id] || { recv: '0', dmg: '0', rej: '0' };
                  return (
                    <tr key={item.id}>
                      <Td className="text-xs font-medium">{item.sku} — {item.product_name}</Td>
                      <Td align="end" className="font-mono text-xs">{item.quantity}</Td>
                      <Td align="end" className="font-mono text-xs text-slate-500">{item.received_qty}</Td>
                      <Td align="end" className="font-mono text-xs font-semibold">{rem}</Td>
                      <Td align="end">
                        <Input
                          type="number"
                          step="0.01"
                          min="0"
                          max={rem}
                          className="w-20 ms-auto text-end font-mono"
                          value={entry.recv}
                          onChange={(e) => setQtyMap((p) => ({ ...p, [item.id]: { ...entry, recv: e.target.value } }))}
                        />
                      </Td>
                      <Td align="end">
                        <Input
                          type="number"
                          step="0.01"
                          min="0"
                          className="w-16 ms-auto text-end font-mono"
                          value={entry.dmg}
                          onChange={(e) => setQtyMap((p) => ({ ...p, [item.id]: { ...entry, dmg: e.target.value } }))}
                        />
                      </Td>
                      <Td align="end">
                        <Input
                          type="number"
                          step="0.01"
                          min="0"
                          className="w-16 ms-auto text-end font-mono"
                          value={entry.rej}
                          onChange={(e) => setQtyMap((p) => ({ ...p, [item.id]: { ...entry, rej: e.target.value } }))}
                        />
                      </Td>
                    </tr>
                  );
                })}
              </tbody>
            </TableShell>
          )}

          <Field label={t(lang, 'notes')}>
            <Textarea value={notes} onChange={(e) => setNotes(e.target.value)} />
          </Field>

          {can('grn.approve') && (
            <label className="flex items-center gap-2 text-xs text-slate-700 cursor-pointer">
              <input type="checkbox" checked={confirmNow} onChange={(e) => setConfirmNow(e.target.checked)} />
              <span>Confirm GRN immediately and add accepted quantities to Main Store stock</span>
            </label>
          )}

          <div className="flex items-center justify-between pt-2">
            <span className="text-[11px] font-mono text-slate-400">Idempotency Key: {idempotencyKey.slice(0, 18)}…</span>
            <div className="flex gap-2">
              <Button variant="secondary" onClick={() => setCreateOpen(false)}>{t(lang, 'cancel')}</Button>
              <Button type="submit" variant="primary">Submit GRN</Button>
            </div>
          </div>
        </form>
      </Modal>

      {/* Reverse GRN Modal (Super Admin Only) */}
      <Modal open={Boolean(reverseTarget)} onClose={() => setReverseTarget(null)} title={`Reverse ${reverseTarget?.grn_number || ''}`} width="max-w-md">
        <form onSubmit={handleReverse} className="space-y-4">
          <p className="text-xs text-slate-600">
            Reversing this GRN creates an immutable negative adjustment entry in the inventory ledger and recalculates PO receiving status.
          </p>
          <Field label="Mandatory Audit Reason" required>
            <Textarea value={reverseReason} onChange={(e) => setReverseReason(e.target.value)} minLength={5} required />
          </Field>
          <div className="flex justify-end gap-2">
            <Button variant="secondary" onClick={() => setReverseTarget(null)}>{t(lang, 'cancel')}</Button>
            <Button type="submit" variant="danger">Confirm Reversal</Button>
          </div>
        </form>
      </Modal>
    </div>
  );
}
