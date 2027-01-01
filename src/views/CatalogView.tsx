import React, { useEffect, useState, useCallback } from 'react';
import QRCode from 'qrcode';
import { Plus, Search, QrCode, Upload } from 'lucide-react';
import { api, uploadAttachmentFile } from '../lib/api';
import { formatMoney, t } from '../lib/i18n';
import type { AuthUser, Category, Language, Product, Supplier } from '../shared/types';
import {
  Button,
  ConfirmDialog,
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

export function ProductsView({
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
  const [products, setProducts] = useState<Product[]>([]);
  const [categories, setCategories] = useState<Category[]>([]);
  const [suppliers, setSuppliers] = useState<Supplier[]>([]);
  const [search, setSearch] = useState('');
  const [statusFilter, setStatusFilter] = useState('all');
  const [loading, setLoading] = useState(true);

  const [modalOpen, setModalOpen] = useState(false);
  const [editing, setEditing] = useState<Product | null>(null);
  const [catModalOpen, setCatModalOpen] = useState(false);
  const [qrProduct, setQrProduct] = useState<{ product: Product; dataUrl: string } | null>(null);
  const [deleteTarget, setDeleteTarget] = useState<Product | null>(null);

  // Form state
  const [sku, setSku] = useState('');
  const [name, setName] = useState('');
  const [nameAr, setNameAr] = useState('');
  const [categoryId, setCategoryId] = useState('');
  const [unit, setUnit] = useState('pcs');
  const [price, setPrice] = useState('0');
  const [supplierId, setSupplierId] = useState('');
  const [barcode, setBarcode] = useState('');
  const [minStock, setMinStock] = useState('0');
  const [openingStock, setOpeningStock] = useState('0');
  const [imageUrl, setImageUrl] = useState('');
  const [description, setDescription] = useState('');
  const [uploading, setUploading] = useState(false);

  // Category form
  const [catName, setCatName] = useState('');
  const [catNameAr, setCatNameAr] = useState('');

  const loadAll = useCallback(async () => {
    setLoading(true);
    try {
      const [pRes, cRes, sRes] = await Promise.all([
        api<{ products: Product[] }>(`/products?search=${encodeURIComponent(search)}&status=${statusFilter}`),
        api<{ categories: Category[] }>('/categories'),
        can('suppliers.view') ? api<{ suppliers: Supplier[] }>('/suppliers') : Promise.resolve({ suppliers: [] }),
      ]);
      setProducts(pRes.products);
      setCategories(cRes.categories);
      setSuppliers(sRes.suppliers);
    } catch (err) {
      notify('error', err instanceof Error ? err.message : 'Failed to load catalog.');
    } finally {
      setLoading(false);
    }
  }, [search, statusFilter]);

  useEffect(() => {
    loadAll();
  }, [loadAll]);

  function openCreate() {
    setEditing(null);
    setSku('');
    setName('');
    setNameAr('');
    setCategoryId('');
    setUnit('pcs');
    setPrice('0');
    setSupplierId('');
    setBarcode('');
    setMinStock('0');
    setOpeningStock('0');
    setImageUrl('');
    setDescription('');
    setModalOpen(true);
  }

  function openEdit(p: Product) {
    setEditing(p);
    setSku(p.sku);
    setName(p.name);
    setNameAr(p.name_ar);
    setCategoryId(p.category_id || '');
    setUnit(p.unit);
    setPrice(String(p.standard_price));
    setSupplierId(p.supplier_id || '');
    setBarcode(p.barcode);
    setMinStock(String(p.min_stock_level));
    setOpeningStock('0');
    setImageUrl(p.image_url);
    setDescription(p.description);
    setModalOpen(true);
  }

  async function handleSaveProduct(e: React.FormEvent) {
    e.preventDefault();
    try {
      if (editing) {
        await api(`/products/${editing.id}`, {
          method: 'PUT',
          body: JSON.stringify({
            name,
            name_ar: nameAr,
            category_id: categoryId || null,
            unit,
            standard_price: Number(price),
            supplier_id: supplierId || null,
            barcode,
            min_stock_level: Number(minStock),
            image_url: imageUrl,
            description,
          }),
        });
        notify('success', 'Product updated. Historical PO prices remain unchanged.');
      } else {
        await api('/products', {
          method: 'POST',
          body: JSON.stringify({
            sku,
            name,
            name_ar: nameAr,
            category_id: categoryId || null,
            unit,
            standard_price: Number(price),
            supplier_id: supplierId || null,
            barcode,
            min_stock_level: Number(minStock),
            opening_stock: Number(openingStock),
            image_url: imageUrl,
            description,
          }),
        });
        notify('success', 'Product added to master catalog.');
      }
      setModalOpen(false);
      loadAll();
    } catch (err) {
      notify('error', err instanceof Error ? err.message : 'Save failed.');
    }
  }

  async function handleAddCategory(e: React.FormEvent) {
    e.preventDefault();
    try {
      await api('/categories', {
        method: 'POST',
        body: JSON.stringify({ name: catName, name_ar: catNameAr }),
      });
      setCatName('');
      setCatNameAr('');
      setCatModalOpen(false);
      notify('success', 'Category created.');
      loadAll();
    } catch (err) {
      notify('error', err instanceof Error ? err.message : 'Failed to create category.');
    }
  }

  async function handleImageUpload(file: File | undefined) {
    if (!file) return;
    setUploading(true);
    try {
      const res = await uploadAttachmentFile(file);
      setImageUrl(res.url);
      notify('success', 'Image uploaded.');
    } catch (err) {
      notify('error', err instanceof Error ? err.message : 'Upload failed.');
    } finally {
      setUploading(false);
    }
  }

  async function openQr(p: Product) {
    const code = p.barcode || p.sku;
    const dataUrl = await QRCode.toDataURL(code, { width: 220, margin: 2 });
    setQrProduct({ product: p, dataUrl });
  }

  async function handleDelete() {
    if (!deleteTarget) return;
    try {
      const res = await api<{ deactivated: boolean }>(`/products/${deleteTarget.id}`, { method: 'DELETE' });
      notify('success', res.deactivated ? 'Product deactivated (used in PO history).' : 'Product deleted.');
      setDeleteTarget(null);
      loadAll();
    } catch (err) {
      notify('error', err instanceof Error ? err.message : 'Delete failed.');
    }
  }

  return (
    <div className="space-y-5">
      <SectionHeader
        title={t(lang, 'navProducts')}
        subtitle={
          lang === 'en'
            ? 'Central catalog used by Purchase Orders. Updating standard prices never modifies historical POs.'
            : 'الكتالوج المركزي المستخدم في أوامر الشراء. تعديل السعر لا يغير أوامر الشراء السابقة.'
        }
        action={
          <div className="flex items-center gap-2">
            {can('products.create') && (
              <Button variant="secondary" size="sm" onClick={() => setCatModalOpen(true)}>
                {lang === 'en' ? 'Add Category' : 'إضافة فئة'}
              </Button>
            )}
            {can('products.create') && (
              <Button variant="primary" size="sm" onClick={openCreate}>
                <Plus className="w-4 h-4" />
                <span>{lang === 'en' ? 'Add Product' : 'إضافة منتج'}</span>
              </Button>
            )}
          </div>
        }
      />

      <Surface className="overflow-hidden">
        <div className="p-4 border-b border-slate-200 flex flex-wrap items-center justify-between gap-3">
          <div className="relative w-full sm:w-80">
            <Search className="w-4 h-4 text-slate-400 absolute start-3 top-1/2 -translate-y-1/2 pointer-events-none" />
            <Input
              className="ps-9"
              placeholder={lang === 'en' ? 'Search SKU, name, barcode...' : 'ابحث بالرمز أو الاسم أو الباركود...'}
              value={search}
              onChange={(e) => setSearch(e.target.value)}
            />
          </div>
          <div className="flex items-center gap-1 p-1 bg-slate-100 rounded-md">
            {['all', 'active', 'inactive'].map((st) => (
              <button
                key={st}
                onClick={() => setStatusFilter(st)}
                className={`px-3 py-1 text-xs font-medium rounded transition-colors cursor-pointer ${
                  statusFilter === st ? 'bg-white text-slate-900 shadow-xs' : 'text-slate-600 hover:text-slate-900'
                }`}
              >
                {st.charAt(0).toUpperCase() + st.slice(1)}
              </button>
            ))}
          </div>
        </div>

        {loading ? (
          <div className="p-8 text-sm text-slate-500">Loading catalog...</div>
        ) : products.length === 0 ? (
          <EmptyState
            title={lang === 'en' ? 'Your product catalog is empty' : 'كتالوج المنتجات فارغ'}
            description={
              lang === 'en'
                ? 'Add real company products with SKU, unit, standard purchase price, and minimum stock threshold.'
                : 'أضف منتجات الشركة الفعلية مع الرمز والوحدة وسعر الشراء والحد الأدنى للمخزون.'
            }
            action={
              can('products.create') ? (
                <Button variant="primary" size="sm" onClick={openCreate}>
                  {lang === 'en' ? 'Add First Product' : 'إضافة أول منتج'}
                </Button>
              ) : undefined
            }
          />
        ) : (
          <TableShell>
            <thead>
              <tr>
                <Th>SKU</Th>
                <Th>{t(lang, 'product')}</Th>
                <Th>{lang === 'en' ? 'Category' : 'الفئة'}</Th>
                <Th align="end">{t(lang, 'unitPrice')}</Th>
                <Th align="end">{lang === 'en' ? 'In Stock' : 'المتوفر'}</Th>
                <Th align="end">{lang === 'en' ? 'Min Level' : 'الحد الأدنى'}</Th>
                <Th>{t(lang, 'status')}</Th>
                <Th align="end">{t(lang, 'actions')}</Th>
              </tr>
            </thead>
            <tbody>
              {products.map((p) => {
                const low = p.min_stock_level > 0 && (p.available_stock || 0) <= p.min_stock_level;
                return (
                  <tr key={p.id} className="hover:bg-slate-50">
                    <Td className="font-mono text-xs font-medium text-slate-900">{p.sku}</Td>
                    <Td>
                      <div className="flex items-center gap-3">
                        {p.image_url ? (
                          <img
                            src={p.image_url}
                            alt={p.name}
                            referrerPolicy="no-referrer"
                            className="w-8 h-8 rounded object-cover border border-slate-200 shrink-0"
                          />
                        ) : (
                          <div className="w-8 h-8 rounded bg-slate-100 border border-slate-200 shrink-0 flex items-center justify-center text-[10px] font-mono text-slate-500">
                            {p.sku.slice(0, 2)}
                          </div>
                        )}
                        <div>
                          <div className="font-medium text-slate-900 text-sm">{lang === 'ar' && p.name_ar ? p.name_ar : p.name}</div>
                          <div className="text-xs text-slate-500">
                            {lang === 'en' && p.name_ar ? p.name_ar : p.supplier_name || p.unit}
                          </div>
                        </div>
                      </div>
                    </Td>
                    <Td className="text-xs text-slate-600">{p.category_name || '—'}</Td>
                    <Td align="end" className="font-mono tabular-nums text-xs">
                      {formatMoney(p.standard_price, currency)}
                    </Td>
                    <Td align="end" className={`font-mono tabular-nums text-xs font-medium ${low ? 'text-red-700' : 'text-slate-900'}`}>
                      {p.available_stock ?? 0} {p.unit}
                    </Td>
                    <Td align="end" className="font-mono tabular-nums text-xs text-slate-500">
                      {p.min_stock_level}
                    </Td>
                    <Td><StatusText status={p.status} /></Td>
                    <Td align="end">
                      <div className="flex items-center justify-end gap-1">
                        <Button variant="ghost" size="sm" onClick={() => openQr(p)} title="Show Barcode / QR">
                          <QrCode className="w-3.5 h-3.5" />
                        </Button>
                        {can('products.edit') && (
                          <Button variant="ghost" size="sm" onClick={() => openEdit(p)}>
                            {t(lang, 'edit')}
                          </Button>
                        )}
                        {can('products.delete') && (
                          <Button variant="ghost" size="sm" className="text-red-600 hover:text-red-700" onClick={() => setDeleteTarget(p)}>
                            {t(lang, 'delete')}
                          </Button>
                        )}
                      </div>
                    </Td>
                  </tr>
                );
              })}
            </tbody>
          </TableShell>
        )}
      </Surface>

      {/* Add / Edit Product Modal */}
      <Modal
        open={modalOpen}
        onClose={() => setModalOpen(false)}
        title={editing ? `Edit Product — ${editing.sku}` : 'Add Product to Catalog'}
      >
        <form onSubmit={handleSaveProduct} className="space-y-4">
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
            <Field label="SKU / Product Code" required>
              <Input value={sku} onChange={(e) => setSku(e.target.value.toUpperCase())} disabled={Boolean(editing)} required />
            </Field>
            <Field label="Barcode / QR Value">
              <Input value={barcode} onChange={(e) => setBarcode(e.target.value)} placeholder="Defaults to SKU" />
            </Field>
            <Field label="Product Name (English)" required>
              <Input value={name} onChange={(e) => setName(e.target.value)} required />
            </Field>
            <Field label="Product Name (Arabic)">
              <Input value={nameAr} onChange={(e) => setNameAr(e.target.value)} dir="rtl" />
            </Field>
            <Field label="Category">
              <Select value={categoryId} onChange={(e) => setCategoryId(e.target.value)}>
                <option value="">Uncategorized</option>
                {categories.map((c) => (
                  <option key={c.id} value={c.id}>{c.name}</option>
                ))}
              </Select>
            </Field>
            <Field label="Default Supplier">
              <Select value={supplierId} onChange={(e) => setSupplierId(e.target.value)}>
                <option value="">None</option>
                {suppliers.map((s) => (
                  <option key={s.id} value={s.id}>{s.name}</option>
                ))}
              </Select>
            </Field>
            <Field label="Unit of Measurement" required>
              <Input value={unit} onChange={(e) => setUnit(e.target.value)} placeholder="pcs, box, kg, m" required />
            </Field>
            <Field label={`Standard Purchase Price (${currency})`} required>
              <Input type="number" step="0.01" min="0" value={price} onChange={(e) => setPrice(e.target.value)} required />
            </Field>
            <Field label="Minimum Stock Level">
              <Input type="number" step="0.01" min="0" value={minStock} onChange={(e) => setMinStock(e.target.value)} />
            </Field>
            {!editing && (
              <Field label="Opening Stock (Main Store)" hint="Optional initial physical count">
                <Input type="number" step="0.01" min="0" value={openingStock} onChange={(e) => setOpeningStock(e.target.value)} />
              </Field>
            )}
          </div>
          <Field label="Product Image (PNG / JPG / WEBP)">
            <div className="flex items-center gap-3">
              <label className="inline-flex items-center gap-2 px-3 py-2 text-xs font-medium border border-slate-300 rounded-md bg-white hover:bg-slate-50 cursor-pointer">
                <Upload className="w-3.5 h-3.5" />
                <span>{uploading ? 'Uploading...' : 'Upload Image'}</span>
                <input
                  type="file"
                  accept="image/png,image/jpeg,image/webp"
                  className="sr-only"
                  onChange={(e) => handleImageUpload(e.target.files?.[0])}
                />
              </label>
              {imageUrl && <span className="text-xs text-emerald-700 font-medium">Image attached</span>}
            </div>
          </Field>
          <Field label="Description">
            <Textarea value={description} onChange={(e) => setDescription(e.target.value)} />
          </Field>
          <div className="pt-2 flex justify-end gap-2">
            <Button variant="secondary" onClick={() => setModalOpen(false)}>{t(lang, 'cancel')}</Button>
            <Button type="submit" variant="primary">{t(lang, 'save')}</Button>
          </div>
        </form>
      </Modal>

      {/* Category Modal */}
      <Modal open={catModalOpen} onClose={() => setCatModalOpen(false)} title="Add Product Category" width="max-w-md">
        <form onSubmit={handleAddCategory} className="space-y-4">
          <Field label="Category Name (English)" required>
            <Input value={catName} onChange={(e) => setCatName(e.target.value)} required />
          </Field>
          <Field label="Category Name (Arabic)">
            <Input value={catNameAr} onChange={(e) => setCatNameAr(e.target.value)} dir="rtl" />
          </Field>
          <div className="flex justify-end gap-2">
            <Button variant="secondary" onClick={() => setCatModalOpen(false)}>{t(lang, 'cancel')}</Button>
            <Button type="submit" variant="primary">{t(lang, 'create')}</Button>
          </div>
        </form>
      </Modal>

      {/* QR Code Modal */}
      <Modal open={Boolean(qrProduct)} onClose={() => setQrProduct(null)} title={qrProduct ? `${qrProduct.product.sku} — QR Code` : ''} width="max-w-sm">
        {qrProduct && (
          <div className="text-center space-y-3 py-2">
            <img src={qrProduct.dataUrl} alt={qrProduct.product.sku} className="mx-auto border border-slate-200 rounded-md" />
            <p className="font-mono text-sm font-semibold text-slate-900">{qrProduct.product.barcode || qrProduct.product.sku}</p>
            <p className="text-xs text-slate-500">{qrProduct.product.name}</p>
          </div>
        )}
      </Modal>

      <ConfirmDialog
        open={Boolean(deleteTarget)}
        title="Delete / Deactivate Product"
        description={`Remove "${deleteTarget?.name}"? Products linked to historical Purchase Orders will be safely deactivated to protect audit history.`}
        confirmLabel="Proceed"
        danger
        onConfirm={handleDelete}
        onClose={() => setDeleteTarget(null)}
      />
    </div>
  );
}

export function SuppliersView({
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
  const [suppliers, setSuppliers] = useState<Supplier[]>([]);
  const [search, setSearch] = useState('');
  const [modalOpen, setModalOpen] = useState(false);
  const [editing, setEditing] = useState<Supplier | null>(null);

  const [name, setName] = useState('');
  const [contact, setContact] = useState('');
  const [phone, setPhone] = useState('');
  const [email, setEmail] = useState('');
  const [address, setAddress] = useState('');
  const [vat, setVat] = useState('');
  const [terms, setTerms] = useState('Net 30');
  const [notes, setNotes] = useState('');

  const load = useCallback(async () => {
    try {
      const res = await api<{ suppliers: Supplier[] }>('/suppliers');
      setSuppliers(res.suppliers);
    } catch (err) {
      notify('error', err instanceof Error ? err.message : 'Failed to load suppliers.');
    }
  }, []);

  useEffect(() => {
    load();
  }, [load]);

  function openCreate() {
    setEditing(null);
    setName(''); setContact(''); setPhone(''); setEmail(''); setAddress(''); setVat(''); setTerms('Net 30'); setNotes('');
    setModalOpen(true);
  }

  function openEdit(s: Supplier) {
    setEditing(s);
    setName(s.name); setContact(s.contact_person); setPhone(s.phone); setEmail(s.email);
    setAddress(s.address); setVat(s.vat_number); setTerms(s.payment_terms); setNotes(s.notes);
    setModalOpen(true);
  }

  async function handleSave(e: React.FormEvent) {
    e.preventDefault();
    try {
      if (editing) {
        await api(`/suppliers/${editing.id}`, {
          method: 'PUT',
          body: JSON.stringify({ name, contact_person: contact, phone, email, address, vat_number: vat, payment_terms: terms, notes }),
        });
        notify('success', 'Supplier updated.');
      } else {
        await api('/suppliers', {
          method: 'POST',
          body: JSON.stringify({ name, contact_person: contact, phone, email, address, vat_number: vat, payment_terms: terms, notes }),
        });
        notify('success', 'Supplier created.');
      }
      setModalOpen(false);
      load();
    } catch (err) {
      notify('error', err instanceof Error ? err.message : 'Save failed.');
    }
  }

  const filtered = suppliers.filter(
    (s) =>
      s.name.toLowerCase().includes(search.toLowerCase()) ||
      s.supplier_code.toLowerCase().includes(search.toLowerCase()) ||
      s.contact_person.toLowerCase().includes(search.toLowerCase())
  );

  return (
    <div className="space-y-5">
      <SectionHeader
        title={t(lang, 'navSuppliers')}
        subtitle={lang === 'en' ? 'Master supplier registry with live committed PO totals and payable balances.' : 'سجل الموردين مع إجماليات أوامر الشراء والأرصدة المستحقة.'}
        action={
          can('suppliers.manage') ? (
            <Button variant="primary" size="sm" onClick={openCreate}>
              <Plus className="w-4 h-4" />
              <span>{lang === 'en' ? 'Add Supplier' : 'إضافة مورد'}</span>
            </Button>
          ) : undefined
        }
      />

      <Surface className="overflow-hidden">
        <div className="p-4 border-b border-slate-200">
          <Input
            className="max-w-sm"
            placeholder={lang === 'en' ? 'Search supplier name or code...' : 'ابحث باسم المورد أو الرمز...'}
            value={search}
            onChange={(e) => setSearch(e.target.value)}
          />
        </div>
        {filtered.length === 0 ? (
          <EmptyState
            title={lang === 'en' ? 'No suppliers registered' : 'لا يوجد موردون مسجلون'}
            description={lang === 'en' ? 'Add verified company suppliers before issuing purchase orders.' : 'أضف موردي الشركة المعتمدين قبل إنشاء أوامر الشراء.'}
            action={can('suppliers.manage') ? <Button variant="primary" size="sm" onClick={openCreate}>Add First Supplier</Button> : undefined}
          />
        ) : (
          <TableShell>
            <thead>
              <tr>
                <Th>ID</Th>
                <Th>{t(lang, 'supplier')}</Th>
                <Th>{lang === 'en' ? 'Contact' : 'جهة الاتصال'}</Th>
                <Th>{lang === 'en' ? 'VAT #' : 'الرقم الضريبي'}</Th>
                <Th align="end">{lang === 'en' ? 'PO Count' : 'الأوامر'}</Th>
                <Th align="end">{lang === 'en' ? 'Committed' : 'المعتمد'}</Th>
                <Th align="end">{lang === 'en' ? 'Paid' : 'المدفوع'}</Th>
                <Th align="end">{lang === 'en' ? 'Balance' : 'الرصيد'}</Th>
                <Th align="end">{t(lang, 'actions')}</Th>
              </tr>
            </thead>
            <tbody>
              {filtered.map((s) => (
                <tr key={s.id} className="hover:bg-slate-50">
                  <Td className="font-mono text-xs">{s.supplier_code}</Td>
                  <Td>
                    <div className="font-medium text-slate-900">{s.name}</div>
                    <div className="text-xs text-slate-500">{s.payment_terms}</div>
                  </Td>
                  <Td className="text-xs">
                    <div>{s.contact_person || '—'}</div>
                    <div className="text-slate-500 font-mono">{s.phone}</div>
                  </Td>
                  <Td className="font-mono text-xs text-slate-600">{s.vat_number || '—'}</Td>
                  <Td align="end" className="font-mono tabular-nums text-xs">{s.po_count ?? 0}</Td>
                  <Td align="end" className="font-mono tabular-nums text-xs">{formatMoney(s.total_po_amount ?? 0, currency)}</Td>
                  <Td align="end" className="font-mono tabular-nums text-xs text-emerald-700">{formatMoney(s.total_paid ?? 0, currency)}</Td>
                  <Td align="end" className="font-mono tabular-nums text-xs font-medium text-slate-900">{formatMoney(s.balance ?? 0, currency)}</Td>
                  <Td align="end">
                    {can('suppliers.manage') && (
                      <Button variant="ghost" size="sm" onClick={() => openEdit(s)}>{t(lang, 'edit')}</Button>
                    )}
                  </Td>
                </tr>
              ))}
            </tbody>
          </TableShell>
        )}
      </Surface>

      <Modal open={modalOpen} onClose={() => setModalOpen(false)} title={editing ? `Edit Supplier — ${editing.supplier_code}` : 'Add Supplier'}>
        <form onSubmit={handleSave} className="space-y-4">
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
            <Field label="Supplier Name" required>
              <Input value={name} onChange={(e) => setName(e.target.value)} required />
            </Field>
            <Field label="Contact Person">
              <Input value={contact} onChange={(e) => setContact(e.target.value)} />
            </Field>
            <Field label="Phone">
              <Input value={phone} onChange={(e) => setPhone(e.target.value)} />
            </Field>
            <Field label="Email">
              <Input type="email" value={email} onChange={(e) => setEmail(e.target.value)} />
            </Field>
            <Field label="VAT / Tax Number">
              <Input value={vat} onChange={(e) => setVat(e.target.value)} />
            </Field>
            <Field label="Payment Terms">
              <Input value={terms} onChange={(e) => setTerms(e.target.value)} placeholder="Net 30 / Cash / 50% Advance" />
            </Field>
          </div>
          <Field label="Address">
            <Input value={address} onChange={(e) => setAddress(e.target.value)} />
          </Field>
          <Field label="Notes">
            <Textarea value={notes} onChange={(e) => setNotes(e.target.value)} />
          </Field>
          <div className="flex justify-end gap-2 pt-2">
            <Button variant="secondary" onClick={() => setModalOpen(false)}>{t(lang, 'cancel')}</Button>
            <Button type="submit" variant="primary">{t(lang, 'save')}</Button>
          </div>
        </form>
      </Modal>
    </div>
  );
}
