import React, { useEffect, useState, useCallback } from 'react';
import { Plus, Upload, ArrowLeftRight } from 'lucide-react';
import { api, makeIdempotencyKey, uploadAttachmentFile } from '../lib/api';
import { formatDate, formatDateTime, formatMoney, t } from '../lib/i18n';
import type {
  AuthUser,
  Department,
  InventoryBalance,
  Language,
  PaymentRecord,
  Product,
  Project,
  PurchaseOrder,
  StockLedgerEntry,
  StockRequest,
  StoreLocation,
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

export function PaymentsView({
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
  const [payments, setPayments] = useState<PaymentRecord[]>([]);
  const [payablePOs, setPayablePOs] = useState<PurchaseOrder[]>([]);
  const [modalOpen, setModalOpen] = useState(false);

  const [poId, setPoId] = useState('');
  const [amount, setAmount] = useState('');
  const [payDate, setPayDate] = useState(new Date().toISOString().slice(0, 10));
  const [method, setMethod] = useState('Bank Transfer');
  const [ref, setRef] = useState('');
  const [attachment, setAttachment] = useState<{ filename: string; url: string } | null>(null);
  const [notes, setNotes] = useState('');
  const [idemKey, setIdemKey] = useState('');
  const [reverseTarget, setReverseTarget] = useState<PaymentRecord | null>(null);
  const [reverseReason, setReverseReason] = useState('');

  const load = useCallback(async () => {
    try {
      const [pyRes, poRes] = await Promise.all([
        api<{ payments: PaymentRecord[] }>('/payments'),
        api<{ purchase_orders: PurchaseOrder[] }>('/purchase-orders'),
      ]);
      setPayments(pyRes.payments);
      setPayablePOs(
        poRes.purchase_orders.filter((po) =>
          ['approved', 'partially_received', 'fully_received', 'closed'].includes(po.status)
        )
      );
    } catch (err) {
      notify('error', err instanceof Error ? err.message : 'Failed to load payments.');
    }
  }, []);

  useEffect(() => {
    load();
  }, [load]);

  function openRecord() {
    const first = payablePOs.find((p) => (p.outstanding_amount ?? 0) > 0) || payablePOs[0];
    setPoId(first?.id || '');
    setAmount(first ? String(first.outstanding_amount ?? first.total_amount) : '');
    setPayDate(new Date().toISOString().slice(0, 10));
    setMethod('Bank Transfer');
    setRef('');
    setAttachment(null);
    setNotes('');
    setIdemKey(makeIdempotencyKey('pay'));
    setModalOpen(true);
  }

  async function handleFile(file: File | undefined) {
    if (!file) return;
    try {
      const up = await uploadAttachmentFile(file);
      setAttachment(up);
      notify('success', `Receipt uploaded: ${up.filename}`);
    } catch (err) {
      notify('error', err instanceof Error ? err.message : 'Upload failed.');
    }
  }

  async function handleRecord(e: React.FormEvent) {
    e.preventDefault();
    try {
      const res = await api<{ payment_number: string }>('/payments', {
        method: 'POST',
        body: JSON.stringify({
          po_id: poId,
          payment_date: payDate,
          amount: Number(amount),
          method,
          transaction_ref: ref,
          attachment_name: attachment?.filename || '',
          attachment_url: attachment?.url || '',
          notes,
          idempotency_key: idemKey,
        }),
      });
      notify('success', `Payment ${res.payment_number} recorded (pending approval). Inventory is unaffected.`);
      setModalOpen(false);
      load();
    } catch (err) {
      notify('error', err instanceof Error ? err.message : 'Failed to record payment.');
    }
  }

  async function handleAction(id: string, action: 'approve' | 'reject' | 'complete') {
    try {
      await api(`/payments/${id}/action`, { method: 'POST', body: JSON.stringify({ action }) });
      notify('success', `Payment ${action} completed.`);
      load();
    } catch (err) {
      notify('error', err instanceof Error ? err.message : 'Payment action failed.');
    }
  }

  async function handleReverse(e: React.FormEvent) {
    e.preventDefault();
    if (!reverseTarget) return;
    try {
      await api(`/payments/${reverseTarget.id}/action`, {
        method: 'POST',
        body: JSON.stringify({ action: 'reverse', reason: reverseReason }),
      });
      notify('success', `${reverseTarget.payment_number} reversed.`);
      setReverseTarget(null);
      setReverseReason('');
      load();
    } catch (err) {
      notify('error', err instanceof Error ? err.message : 'Reversal failed.');
    }
  }

  const selectedPo = payablePOs.find((p) => p.id === poId);

  return (
    <div className="space-y-5">
      <SectionHeader
        title={t(lang, 'navPayments')}
        subtitle={
          lang === 'en'
            ? 'Independent from goods receiving. Supports partial and multiple payments per Purchase Order with mandatory approval.'
            : 'منفصلة عن استلام البضائع. تدعم الدفعات الجزئية والمتعددة لكل أمر شراء مع اعتماد إلزامي.'
        }
        action={
          can('payments.record') ? (
            <Button variant="primary" size="sm" onClick={openRecord} disabled={payablePOs.length === 0}>
              <Plus className="w-4 h-4" />
              <span>{lang === 'en' ? 'Record Payment' : 'تسجيل دفعة'}</span>
            </Button>
          ) : undefined
        }
      />

      <Surface className="overflow-hidden">
        {payments.length === 0 ? (
          <EmptyState
            title={lang === 'en' ? 'No payment records yet' : 'لا توجد دفعات مسجلة'}
            description={lang === 'en' ? 'Record partial or full payments against approved Purchase Orders.' : 'سجل الدفعات الجزئية أو الكلية مقابل أوامر الشراء المعتمدة.'}
          />
        ) : (
          <TableShell>
            <thead>
              <tr>
                <Th>Payment #</Th>
                <Th>PO #</Th>
                <Th>{t(lang, 'supplier')}</Th>
                <Th>{t(lang, 'date')}</Th>
                <Th align="end">{t(lang, 'amount')}</Th>
                <Th>{lang === 'en' ? 'Method / Ref' : 'الطريقة / المرجع'}</Th>
                <Th>{lang === 'en' ? 'Approval' : 'الاعتماد'}</Th>
                <Th>{lang === 'en' ? 'Payment Status' : 'حالة الدفع'}</Th>
                <Th align="end">{t(lang, 'actions')}</Th>
              </tr>
            </thead>
            <tbody>
              {payments.map((py) => (
                <tr key={py.id} className="hover:bg-slate-50">
                  <Td className="font-mono text-xs font-medium text-slate-900">{py.payment_number}</Td>
                  <Td className="font-mono text-xs">{py.po_number}</Td>
                  <Td>{py.supplier_name}</Td>
                  <Td className="text-xs text-slate-500 tabular-nums">{formatDate(py.payment_date)}</Td>
                  <Td align="end" className="font-mono tabular-nums text-xs font-semibold text-slate-900">
                    {formatMoney(py.amount, currency)}
                  </Td>
                  <Td className="text-xs text-slate-600">
                    <div>{py.method}</div>
                    <div className="font-mono text-slate-400">
                      {py.transaction_ref || '—'}
                      {py.attachment_url && (
                        <a href={py.attachment_url} target="_blank" rel="noreferrer" className="ms-2 text-blue-700 hover:underline">
                          Receipt
                        </a>
                      )}
                    </div>
                  </Td>
                  <Td><StatusText status={py.approval_status} /></Td>
                  <Td><StatusText status={py.payment_status} /></Td>
                  <Td align="end">
                    <div className="flex items-center justify-end gap-1">
                      {py.approval_status === 'pending' && can('payments.approve') && (
                        <>
                          <Button variant="secondary" size="sm" onClick={() => handleAction(py.id, 'approve')}>Approve</Button>
                          <Button variant="ghost" size="sm" className="text-red-600" onClick={() => handleAction(py.id, 'reject')}>Reject</Button>
                        </>
                      )}
                      {py.approval_status === 'approved' && py.payment_status === 'draft' && can('payments.complete') && (
                        <Button variant="primary" size="sm" onClick={() => handleAction(py.id, 'complete')}>Mark Paid</Button>
                      )}
                      {py.payment_status === 'completed' && can('payments.reverse') && (
                        <Button variant="ghost" size="sm" className="text-red-600" onClick={() => setReverseTarget(py)}>Reverse</Button>
                      )}
                    </div>
                  </Td>
                </tr>
              ))}
            </tbody>
          </TableShell>
        )}
      </Surface>

      <Modal open={modalOpen} onClose={() => setModalOpen(false)} title="Record Supplier Payment" width="max-w-lg">
        <form onSubmit={handleRecord} className="space-y-4">
          <Field label="Purchase Order" required>
            <Select
              value={poId}
              onChange={(e) => {
                setPoId(e.target.value);
                const po = payablePOs.find((p) => p.id === e.target.value);
                if (po) setAmount(String(po.outstanding_amount ?? po.total_amount));
              }}
              required
            >
              {payablePOs.map((po) => (
                <option key={po.id} value={po.id}>
                  {po.po_number} — {po.supplier_name} (Due: {formatMoney(po.outstanding_amount ?? 0, currency)})
                </option>
              ))}
            </Select>
          </Field>
          {selectedPo && (
            <div className="flex items-center justify-between px-3 py-2 bg-slate-50 border border-slate-200 rounded text-xs font-mono tabular-nums">
              <span>PO Total: {formatMoney(selectedPo.total_amount, currency)}</span>
              <span>Paid: {formatMoney(selectedPo.paid_amount || 0, currency)}</span>
              <span className="font-semibold text-slate-900">Remaining: {formatMoney(selectedPo.outstanding_amount || 0, currency)}</span>
            </div>
          )}
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
            <Field label={`Payment Amount (${currency})`} required>
              <Input type="number" step="0.01" min="0.01" value={amount} onChange={(e) => setAmount(e.target.value)} required />
            </Field>
            <Field label="Payment Date" required>
              <Input type="date" value={payDate} onChange={(e) => setPayDate(e.target.value)} required />
            </Field>
            <Field label="Payment Method" required>
              <Select value={method} onChange={(e) => setMethod(e.target.value)}>
                <option>Bank Transfer</option>
                <option>Wire / SADAD</option>
                <option>Check</option>
                <option>Card</option>
                <option>Cash</option>
              </Select>
            </Field>
            <Field label="Transaction Reference">
              <Input value={ref} onChange={(e) => setRef(e.target.value)} placeholder="TRF-123456" />
            </Field>
          </div>
          <Field label="Receipt Attachment (PDF / Image)">
            <label className="inline-flex items-center gap-2 px-3 py-2 text-xs font-medium border border-slate-300 rounded-md bg-white hover:bg-slate-50 cursor-pointer">
              <Upload className="w-3.5 h-3.5" />
              <span>{attachment ? attachment.filename : 'Upload Receipt'}</span>
              <input type="file" accept="application/pdf,image/png,image/jpeg" className="sr-only" onChange={(e) => handleFile(e.target.files?.[0])} />
            </label>
          </Field>
          <Field label="Notes">
            <Textarea value={notes} onChange={(e) => setNotes(e.target.value)} />
          </Field>
          <div className="flex justify-end gap-2 pt-2">
            <Button variant="secondary" onClick={() => setModalOpen(false)}>{t(lang, 'cancel')}</Button>
            <Button type="submit" variant="primary">Record Payment</Button>
          </div>
        </form>
      </Modal>

      <Modal open={Boolean(reverseTarget)} onClose={() => setReverseTarget(null)} title={`Reverse ${reverseTarget?.payment_number || ''}`} width="max-w-md">
        <form onSubmit={handleReverse} className="space-y-4">
          <p className="text-xs text-slate-600">
            Reversals preserve the original payment in history and create a permanent audit record.
          </p>
          <Field label="Mandatory Reason" required>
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

export function InventoryView({
  user,
  lang,
  notify,
}: {
  user: AuthUser;
  lang: Language;
  notify: (type: 'success' | 'error' | 'info', text: string) => void;
}) {
  const can = (p: string) => user.role === 'super_admin' || user.permissions.includes(p);
  const [balances, setBalances] = useState<InventoryBalance[]>([]);
  const [stores, setStores] = useState<StoreLocation[]>([]);
  const [ledger, setLedger] = useState<StockLedgerEntry[]>([]);
  const [storeFilter, setStoreFilter] = useState('all');
  const [lowOnly, setLowOnly] = useState(false);
  const [tab, setTab] = useState<'balances' | 'ledger'>('balances');

  const [adjOpen, setAdjOpen] = useState(false);
  const [adjItem, setAdjItem] = useState<InventoryBalance | null>(null);
  const [adjDelta, setAdjDelta] = useState('0');
  const [adjReason, setAdjReason] = useState('');

  const load = useCallback(async () => {
    try {
      const [bRes, sRes, lRes] = await Promise.all([
        api<{ balances: InventoryBalance[] }>(`/inventory?store_id=${storeFilter}&low_only=${lowOnly ? '1' : '0'}`),
        api<{ stores: StoreLocation[] }>('/org/stores'),
        api<{ ledger: StockLedgerEntry[] }>('/inventory/ledger'),
      ]);
      setBalances(bRes.balances);
      setStores(sRes.stores);
      setLedger(lRes.ledger);
    } catch (err) {
      notify('error', err instanceof Error ? err.message : 'Failed to load inventory.');
    }
  }, [storeFilter, lowOnly]);

  useEffect(() => {
    load();
  }, [load]);

  async function handleAdjust(e: React.FormEvent) {
    e.preventDefault();
    if (!adjItem) return;
    try {
      await api('/inventory/adjust', {
        method: 'POST',
        body: JSON.stringify({
          store_id: adjItem.store_id,
          product_id: adjItem.product_id,
          quantity_delta: Number(adjDelta),
          reason: adjReason,
        }),
      });
      notify('success', 'Stock adjustment recorded with audit trail.');
      setAdjOpen(false);
      load();
    } catch (err) {
      notify('error', err instanceof Error ? err.message : 'Adjustment failed.');
    }
  }

  return (
    <div className="space-y-5">
      <SectionHeader
        title={t(lang, 'navInventory')}
        subtitle={
          lang === 'en'
            ? 'Live stock balances driven strictly by confirmed GRNs, approved issues/transfers, and audited adjustments.'
            : 'أرصدة المخزون المباشرة الناتجة عن الاستلام المؤكد والصرف والنقل المعتمد والتسويات الموثقة.'
        }
        action={
          <div className="inline-flex items-center gap-1 p-1 bg-slate-100 rounded-md">
            <button
              onClick={() => setTab('balances')}
              className={`px-3 py-1 text-xs font-medium rounded cursor-pointer ${tab === 'balances' ? 'bg-white text-slate-900 shadow-xs' : 'text-slate-600'}`}
            >
              Stock Balances
            </button>
            <button
              onClick={() => setTab('ledger')}
              className={`px-3 py-1 text-xs font-medium rounded cursor-pointer ${tab === 'ledger' ? 'bg-white text-slate-900 shadow-xs' : 'text-slate-600'}`}
            >
              Movement Ledger
            </button>
          </div>
        }
      />

      {tab === 'balances' ? (
        <Surface className="overflow-hidden">
          <div className="p-4 border-b border-slate-200 flex flex-wrap items-center justify-between gap-3">
            <Select className="w-56" value={storeFilter} onChange={(e) => setStoreFilter(e.target.value)}>
              <option value="all">All Stores</option>
              {stores.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}
            </Select>
            <label className="flex items-center gap-2 text-xs text-slate-700 cursor-pointer">
              <input type="checkbox" checked={lowOnly} onChange={(e) => setLowOnly(e.target.checked)} />
              <span>Show low stock only</span>
            </label>
          </div>
          {balances.length === 0 ? (
            <EmptyState
              title="No inventory balances yet"
              description="Balances appear automatically when you add products or confirm Goods Received Notes."
            />
          ) : (
            <TableShell>
              <thead>
                <tr>
                  <Th>SKU</Th>
                  <Th>Product</Th>
                  <Th>Store</Th>
                  <Th align="end">Opening</Th>
                  <Th align="end">Received</Th>
                  <Th align="end">Issued</Th>
                  <Th align="end">Trans. In/Out</Th>
                  <Th align="end">Adjustments</Th>
                  <Th align="end">Available</Th>
                  <Th align="end">Action</Th>
                </tr>
              </thead>
              <tbody>
                {balances.map((b) => {
                  const low = b.min_stock_level > 0 && b.available_stock <= b.min_stock_level;
                  return (
                    <tr key={b.id} className="hover:bg-slate-50">
                      <Td className="font-mono text-xs font-medium">{b.sku}</Td>
                      <Td>
                        <div className="font-medium text-slate-900">{b.product_name}</div>
                        <div className="text-xs text-slate-500">{b.category_name} · Min {b.min_stock_level}</div>
                      </Td>
                      <Td className="text-xs text-slate-600">{b.store_name}</Td>
                      <Td align="end" className="font-mono tabular-nums text-xs">{b.opening_stock}</Td>
                      <Td align="end" className="font-mono tabular-nums text-xs text-emerald-700">{b.received_stock}</Td>
                      <Td align="end" className="font-mono tabular-nums text-xs">{b.issued_stock}</Td>
                      <Td align="end" className="font-mono tabular-nums text-xs">+{b.transferred_in} / -{b.transferred_out}</Td>
                      <Td align="end" className="font-mono tabular-nums text-xs">{b.adjustments}</Td>
                      <Td align="end" className={`font-mono tabular-nums text-xs font-semibold ${low ? 'text-red-700' : 'text-slate-900'}`}>
                        {b.available_stock} {b.unit}
                      </Td>
                      <Td align="end">
                        {can('inventory.adjust') && (
                          <Button
                            variant="ghost"
                            size="sm"
                            onClick={() => {
                              setAdjItem(b);
                              setAdjDelta('0');
                              setAdjReason('');
                              setAdjOpen(true);
                            }}
                          >
                            Adjust
                          </Button>
                        )}
                      </Td>
                    </tr>
                  );
                })}
              </tbody>
            </TableShell>
          )}
        </Surface>
      ) : (
        <Surface className="overflow-hidden">
          {ledger.length === 0 ? (
            <EmptyState title="No movements recorded" description="Every opening balance, GRN receipt, issue, transfer, and adjustment is logged immutably." />
          ) : (
            <TableShell>
              <thead>
                <tr>
                  <Th>Timestamp</Th>
                  <Th>SKU</Th>
                  <Th>Product</Th>
                  <Th>Store</Th>
                  <Th>Type</Th>
                  <Th align="end">Delta</Th>
                  <Th align="end">Balance After</Th>
                  <Th>Reference</Th>
                  <Th>Actor</Th>
                </tr>
              </thead>
              <tbody>
                {ledger.map((l) => (
                  <tr key={l.id} className="hover:bg-slate-50">
                    <Td className="text-xs font-mono text-slate-500 whitespace-nowrap">{formatDateTime(l.created_at)}</Td>
                    <Td className="font-mono text-xs">{l.sku}</Td>
                    <Td className="text-xs">{l.product_name}</Td>
                    <Td className="text-xs text-slate-600">{l.store_name}</Td>
                    <Td className="text-xs">{l.movement_type.replace(/_/g, ' ')}</Td>
                    <Td align="end" className={`font-mono tabular-nums text-xs font-semibold ${l.quantity_delta >= 0 ? 'text-emerald-700' : 'text-red-700'}`}>
                      {l.quantity_delta >= 0 ? `+${l.quantity_delta}` : l.quantity_delta}
                    </Td>
                    <Td align="end" className="font-mono tabular-nums text-xs">{l.balance_after}</Td>
                    <Td className="font-mono text-xs text-slate-600">{l.reference_number}</Td>
                    <Td className="text-xs text-slate-600">{l.created_by_name || 'System'}</Td>
                  </tr>
                ))}
              </tbody>
            </TableShell>
          )}
        </Surface>
      )}

      <Modal open={adjOpen} onClose={() => setAdjOpen(false)} title={`Adjust Stock — ${adjItem?.sku || ''}`} width="max-w-md">
        <form onSubmit={handleAdjust} className="space-y-4">
          <p className="text-xs text-slate-600">
            Current available stock: <strong className="font-mono">{adjItem?.available_stock} {adjItem?.unit}</strong>
          </p>
          <Field label="Quantity Delta (use negative to subtract)" required>
            <Input type="number" step="0.01" value={adjDelta} onChange={(e) => setAdjDelta(e.target.value)} required />
          </Field>
          <Field label="Reason for Adjustment" required>
            <Textarea value={adjReason} onChange={(e) => setAdjReason(e.target.value)} minLength={4} required />
          </Field>
          <div className="flex justify-end gap-2">
            <Button variant="secondary" onClick={() => setAdjOpen(false)}>{t(lang, 'cancel')}</Button>
            <Button type="submit" variant="primary">Apply Adjustment</Button>
          </div>
        </form>
      </Modal>
    </div>
  );
}

export function StockRequestsView({
  user,
  lang,
  notify,
}: {
  user: AuthUser;
  lang: Language;
  notify: (type: 'success' | 'error' | 'info', text: string) => void;
}) {
  const can = (p: string) => user.role === 'super_admin' || user.permissions.includes(p);
  const [requests, setRequests] = useState<StockRequest[]>([]);
  const [products, setProducts] = useState<Product[]>([]);
  const [stores, setStores] = useState<StoreLocation[]>([]);
  const [departments, setDepartments] = useState<Department[]>([]);
  const [projects, setProjects] = useState<Project[]>([]);

  const [modalOpen, setModalOpen] = useState(false);
  const [reqType, setReqType] = useState<'issue' | 'transfer'>('issue');
  const [fromStore, setFromStore] = useState('store-main');
  const [toStore, setToStore] = useState('');
  const [deptId, setDeptId] = useState('');
  const [projId, setProjId] = useState('');
  const [receivedBy, setReceivedBy] = useState('');
  const [notes, setNotes] = useState('');
  const [prodId, setProdId] = useState('');
  const [qty, setQty] = useState('1');

  const load = useCallback(async () => {
    try {
      const [srRes, pRes, sRes, dRes, prRes] = await Promise.all([
        api<{ requests: StockRequest[] }>('/stock-requests'),
        api<{ products: Product[] }>('/products?status=active'),
        api<{ stores: StoreLocation[] }>('/org/stores'),
        can('org.view') ? api<{ departments: Department[] }>('/org/departments') : Promise.resolve({ departments: [] }),
        can('org.view') ? api<{ projects: Project[] }>('/org/projects') : Promise.resolve({ projects: [] }),
      ]);
      setRequests(srRes.requests);
      setProducts(pRes.products);
      setStores(sRes.stores);
      setDepartments(dRes.departments);
      setProjects(prRes.projects);
    } catch (err) {
      notify('error', err instanceof Error ? err.message : 'Failed to load stock requests.');
    }
  }, []);

  useEffect(() => {
    load();
  }, [load]);

  function openNew() {
    setReqType('issue');
    setFromStore(stores[0]?.id || 'store-main');
    setToStore(stores[1]?.id || '');
    setDeptId('');
    setProjId('');
    setReceivedBy('');
    setNotes('');
    setProdId(products[0]?.id || '');
    setQty('1');
    setModalOpen(true);
  }

  async function handleCreate(e: React.FormEvent) {
    e.preventDefault();
    try {
      await api('/stock-requests', {
        method: 'POST',
        body: JSON.stringify({
          request_type: reqType,
          from_store_id: fromStore,
          to_store_id: reqType === 'transfer' ? toStore : null,
          department_id: deptId || null,
          project_id: projId || null,
          received_by_name: receivedBy,
          notes,
          items: [{ product_id: prodId, requested_qty: Number(qty) }],
        }),
      });
      notify('success', 'Stock request submitted for approval.');
      setModalOpen(false);
      load();
    } catch (err) {
      notify('error', err instanceof Error ? err.message : 'Failed to create request.');
    }
  }

  async function handleAction(id: string, action: 'approve' | 'reject' | 'issue') {
    try {
      await api(`/stock-requests/${id}/action`, { method: 'POST', body: JSON.stringify({ action }) });
      notify('success', `Stock request ${action} completed.`);
      load();
    } catch (err) {
      notify('error', err instanceof Error ? err.message : 'Action failed.');
    }
  }

  return (
    <div className="space-y-5">
      <SectionHeader
        title={t(lang, 'navStockRequests')}
        subtitle={
          lang === 'en'
            ? 'Department/project stock issues and store-to-store transfers with approval control.'
            : 'طلبات صرف المخزون للأقسام والمشاريع ونقل البضائع بين المستودعات.'
        }
        action={
          can('inventory.transfer') ? (
            <Button variant="primary" size="sm" onClick={openNew} disabled={products.length === 0}>
              <ArrowLeftRight className="w-4 h-4" />
              <span>{lang === 'en' ? 'New Issue / Transfer' : 'طلب صرف / نقل'}</span>
            </Button>
          ) : undefined
        }
      />

      <Surface className="overflow-hidden">
        {requests.length === 0 ? (
          <EmptyState
            title="No stock issues or transfers yet"
            description="Create a department issue request or store-to-store transfer to track internal consumption."
          />
        ) : (
          <TableShell>
            <thead>
              <tr>
                <Th>Ref #</Th>
                <Th>Type</Th>
                <Th>From → Destination</Th>
                <Th>Items</Th>
                <Th>Requested By</Th>
                <Th>Date</Th>
                <Th>{t(lang, 'status')}</Th>
                <Th align="end">{t(lang, 'actions')}</Th>
              </tr>
            </thead>
            <tbody>
              {requests.map((r) => (
                <tr key={r.id} className="hover:bg-slate-50">
                  <Td className="font-mono text-xs font-medium">{r.request_number}</Td>
                  <Td className="text-xs capitalize">{r.request_type}</Td>
                  <Td className="text-xs">
                    {r.from_store_name} → {r.request_type === 'transfer' ? r.to_store_name : r.department_name || r.project_name || 'Internal'}
                  </Td>
                  <Td className="text-xs">
                    {(r.items || []).map((i) => `${i.sku} (${i.requested_qty} ${i.unit})`).join(', ')}
                  </Td>
                  <Td className="text-xs text-slate-600">{r.requested_by_name}</Td>
                  <Td className="text-xs text-slate-500 tabular-nums">{formatDate(r.created_at)}</Td>
                  <Td><StatusText status={r.status} /></Td>
                  <Td align="end">
                    <div className="flex items-center justify-end gap-1">
                      {r.status === 'pending' && can('inventory.approve_issue') && (
                        <>
                          <Button variant="secondary" size="sm" onClick={() => handleAction(r.id, 'approve')}>Approve</Button>
                          <Button variant="ghost" size="sm" className="text-red-600" onClick={() => handleAction(r.id, 'reject')}>Reject</Button>
                        </>
                      )}
                      {r.status === 'approved' && can('inventory.transfer') && (
                        <Button variant="primary" size="sm" onClick={() => handleAction(r.id, 'issue')}>Issue Stock</Button>
                      )}
                    </div>
                  </Td>
                </tr>
              ))}
            </tbody>
          </TableShell>
        )}
      </Surface>

      <Modal open={modalOpen} onClose={() => setModalOpen(false)} title="Create Stock Issue / Transfer" width="max-w-lg">
        <form onSubmit={handleCreate} className="space-y-4">
          <div className="grid grid-cols-2 gap-4">
            <Field label="Request Type" required>
              <Select value={reqType} onChange={(e) => setReqType(e.target.value as 'issue' | 'transfer')}>
                <option value="issue">Department / Project Issue</option>
                <option value="transfer">Store-to-Store Transfer</option>
              </Select>
            </Field>
            <Field label="Source Store" required>
              <Select value={fromStore} onChange={(e) => setFromStore(e.target.value)}>
                {stores.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}
              </Select>
            </Field>
            {reqType === 'transfer' ? (
              <Field label="Destination Store" required>
                <Select value={toStore} onChange={(e) => setToStore(e.target.value)} required>
                  <option value="">Select destination...</option>
                  {stores.filter((s) => s.id !== fromStore).map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}
                </Select>
              </Field>
            ) : (
              <>
                <Field label="Department">
                  <Select value={deptId} onChange={(e) => setDeptId(e.target.value)}>
                    <option value="">None</option>
                    {departments.map((d) => <option key={d.id} value={d.id}>{d.name}</option>)}
                  </Select>
                </Field>
                <Field label="Project">
                  <Select value={projId} onChange={(e) => setProjId(e.target.value)}>
                    <option value="">None</option>
                    {projects.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
                  </Select>
                </Field>
              </>
            )}
            <Field label="Received By (Name)">
              <Input value={receivedBy} onChange={(e) => setReceivedBy(e.target.value)} />
            </Field>
          </div>
          <div className="grid grid-cols-3 gap-3">
            <div className="col-span-2">
              <Field label="Product" required>
                <Select value={prodId} onChange={(e) => setProdId(e.target.value)} required>
                  {products.map((p) => <option key={p.id} value={p.id}>{p.sku} — {p.name} (Avail: {p.available_stock ?? 0})</option>)}
                </Select>
              </Field>
            </div>
            <Field label="Quantity" required>
              <Input type="number" step="0.01" min="0.01" value={qty} onChange={(e) => setQty(e.target.value)} required />
            </Field>
          </div>
          <Field label="Notes">
            <Textarea value={notes} onChange={(e) => setNotes(e.target.value)} />
          </Field>
          <div className="flex justify-end gap-2">
            <Button variant="secondary" onClick={() => setModalOpen(false)}>{t(lang, 'cancel')}</Button>
            <Button type="submit" variant="primary">Submit Request</Button>
          </div>
        </form>
      </Modal>
    </div>
  );
}
