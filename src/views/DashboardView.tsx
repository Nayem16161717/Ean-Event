import React, { useEffect, useState } from 'react';
import {
  BarChart,
  Bar,
  XAxis,
  YAxis,
  Tooltip,
  ResponsiveContainer,
  CartesianGrid,
} from 'recharts';
import { api } from '../lib/api';
import { formatDate, formatMoney, t } from '../lib/i18n';
import type { AuthUser, Language } from '../shared/types';
import { Button, EmptyState, SectionHeader, StatusText, Surface, TableShell, Td, Th } from '../components/ui';

interface DashboardData {
  kpis: {
    total_products: number;
    total_suppliers: number;
    total_stock_value: number;
    low_stock_count: number;
    pending_orders: number;
    awaiting_approval: number;
    total_po_value: number;
    total_paid: number;
    outstanding_payments: number;
    pending_payments_count: number;
    pending_issue_requests: number;
    confirmed_grn_count: number;
  };
  po_status_breakdown: Array<{ status: string; cnt: number; total: number }>;
  recent_pos: Array<{ id: string; po_number: string; order_date: string; total_amount: number; status: string; supplier_name: string }>;
  recent_grns: Array<{ id: string; grn_number: string; received_date: string; status: string; po_number: string }>;
  low_stock_items: Array<{ id: string; sku: string; name: string; unit: string; min_stock_level: number; available_stock: number }>;
}

export function DashboardView({
  user,
  lang,
  currency,
  onNavigate,
}: {
  user: AuthUser;
  lang: Language;
  currency: string;
  onNavigate: (view: string) => void;
}) {
  const [data, setData] = useState<DashboardData | null>(null);
  const [loading, setLoading] = useState(true);
  const can = (p: string) => user.role === 'super_admin' || user.permissions.includes(p);

  useEffect(() => {
    setLoading(true);
    api<DashboardData>('/dashboard')
      .then(setData)
      .finally(() => setLoading(false));
  }, []);

  if (loading || !data) {
    return (
      <div className="space-y-6">
        <div className="h-12 bg-slate-200/60 rounded-lg animate-pulse" />
        <div className="grid grid-cols-2 lg:grid-cols-4 gap-4">
          {Array.from({ length: 4 }).map((_, i) => (
            <div key={i} className="h-24 bg-slate-200/60 rounded-lg animate-pulse" />
          ))}
        </div>
      </div>
    );
  }

  const k = data.kpis;
  const chartData = data.po_status_breakdown.map((r) => ({
    status: r.status.replace(/_/g, ' '),
    count: r.cnt,
    value: Math.round(r.total),
  }));

  const metricCards = [
    { label: t(lang, 'kpiProducts'), value: String(k.total_products), meta: `${k.total_suppliers} ${t(lang, 'kpiSuppliers').toLowerCase()}` },
    { label: t(lang, 'kpiStockValue'), value: formatMoney(k.total_stock_value, currency), meta: `${k.low_stock_count} ${t(lang, 'kpiLowStock').toLowerCase()}` },
    { label: t(lang, 'kpiPendingPOs'), value: String(k.pending_orders), meta: `${k.awaiting_approval} ${t(lang, 'kpiAwaitingApproval').toLowerCase()}` },
    { label: t(lang, 'kpiOutstanding'), value: formatMoney(k.outstanding_payments, currency), meta: `${formatMoney(k.total_paid, currency)} ${t(lang, 'kpiTotalPaid').toLowerCase()}` },
  ];

  return (
    <div className="space-y-6">
      <SectionHeader
        title={t(lang, 'navDashboard')}
        subtitle={`${user.full_name} · ${user.role.replace('_', ' ')}`}
        action={
          can('po.create') ? (
            <Button variant="primary" size="sm" onClick={() => onNavigate('pos')}>
              {lang === 'en' ? 'New Purchase Order' : 'أمر شراء جديد'}
            </Button>
          ) : undefined
        }
      />

      {/* KPI Grid (Single-level elevation, tabular numerals) */}
      <div className="grid grid-cols-1 sm:grid-cols-2 xl:grid-cols-4 gap-4">
        {metricCards.map((m) => (
          <Surface key={m.label} className="p-5">
            <p className="text-xs font-medium text-slate-500">{m.label}</p>
            <p className="font-mono tabular-nums text-2xl font-semibold text-slate-900 mt-2 tracking-tight">
              {m.value}
            </p>
            <p className="text-xs text-slate-500 mt-1.5">{m.meta}</p>
          </Surface>
        ))}
      </div>

      {/* Secondary operational metrics row (unboxed dividers) */}
      <div className="grid grid-cols-2 lg:grid-cols-4 gap-6 px-1 py-3 border-y border-slate-200 text-sm">
        <div>
          <span className="text-xs text-slate-500 block">{t(lang, 'kpiGRNs')}</span>
          <span className="font-mono tabular-nums font-semibold text-slate-900">{k.confirmed_grn_count}</span>
        </div>
        <div>
          <span className="text-xs text-slate-500 block">{t(lang, 'kpiPendingIssues')}</span>
          <span className="font-mono tabular-nums font-semibold text-slate-900">{k.pending_issue_requests}</span>
        </div>
        <div>
          <span className="text-xs text-slate-500 block">{lang === 'en' ? 'Pending Payments' : 'مدفوعات معلقة'}</span>
          <span className="font-mono tabular-nums font-semibold text-slate-900">{k.pending_payments_count}</span>
        </div>
        <div>
          <span className="text-xs text-slate-500 block">{lang === 'en' ? 'Committed PO Total' : 'إجمالي أوامر الشراء المعتمدة'}</span>
          <span className="font-mono tabular-nums font-semibold text-slate-900">{formatMoney(k.total_po_value, currency)}</span>
        </div>
      </div>

      <div className="grid grid-cols-1 xl:grid-cols-12 gap-6 items-stretch">
        {/* PO Breakdown Chart */}
        <Surface className="xl:col-span-5 p-5 flex flex-col">
          <h3 className="text-sm font-semibold text-slate-900 mb-4">
            {lang === 'en' ? 'Purchase Orders by Status' : 'أوامر الشراء حسب الحالة'}
          </h3>
          {chartData.length === 0 ? (
            <div className="flex-1 flex items-center justify-center">
              <EmptyState
                title={lang === 'en' ? 'No purchase orders yet' : 'لا توجد أوامر شراء بعد'}
                description={
                  lang === 'en'
                    ? 'Add products and suppliers, then create your first purchase order to populate live status analytics.'
                    : 'أضف المنتجات والموردين ثم أنشئ أول أمر شراء لعرض الإحصائيات المباشرة.'
                }
                action={
                  can('products.create') ? (
                    <Button size="sm" onClick={() => onNavigate('products')}>
                      {lang === 'en' ? 'Add First Product' : 'إضافة أول منتج'}
                    </Button>
                  ) : undefined
                }
              />
            </div>
          ) : (
            <div className="h-60 w-full">
              <ResponsiveContainer width="100%" height="100%">
                <BarChart data={chartData} margin={{ top: 4, right: 8, left: -16, bottom: 4 }}>
                  <CartesianGrid strokeDasharray="3 3" stroke="#e2e8f0" vertical={false} />
                  <XAxis dataKey="status" tick={{ fontSize: 11, fill: '#64748b' }} />
                  <YAxis allowDecimals={false} tick={{ fontSize: 11, fill: '#64748b' }} />
                  <Tooltip
                    contentStyle={{
                      borderRadius: 6,
                      border: '1px solid #e2e8f0',
                      fontSize: 12,
                    }}
                  />
                  <Bar dataKey="count" fill="#1d4ed8" radius={[4, 4, 0, 0]} />
                </BarChart>
              </ResponsiveContainer>
            </div>
          )}
        </Surface>

        {/* Recent Purchase Orders */}
        <Surface className="xl:col-span-7 overflow-hidden">
          <div className="px-5 py-4 border-b border-slate-200 flex items-center justify-between">
            <h3 className="text-sm font-semibold text-slate-900">{t(lang, 'recentPOs')}</h3>
            {can('po.view') && (
              <Button variant="ghost" size="sm" onClick={() => onNavigate('pos')}>
                {lang === 'en' ? 'View All' : 'عرض الكل'}
              </Button>
            )}
          </div>
          {data.recent_pos.length === 0 ? (
            <EmptyState
              title={lang === 'en' ? 'No purchase orders recorded' : 'لا توجد أوامر شراء مسجلة'}
              description={lang === 'en' ? 'Create real purchase orders from the catalog.' : 'أنشئ أوامر شراء حقيقية من الكتالوج.'}
            />
          ) : (
            <TableShell>
              <thead>
                <tr>
                  <Th>PO #</Th>
                  <Th>{t(lang, 'supplier')}</Th>
                  <Th>{t(lang, 'date')}</Th>
                  <Th align="end">{t(lang, 'total')}</Th>
                  <Th>{t(lang, 'status')}</Th>
                </tr>
              </thead>
              <tbody>
                {data.recent_pos.map((po) => (
                  <tr key={po.id} className="hover:bg-slate-50">
                    <Td className="font-mono text-xs font-medium text-slate-900">{po.po_number}</Td>
                    <Td>{po.supplier_name}</Td>
                    <Td className="text-xs text-slate-500 tabular-nums">{formatDate(po.order_date)}</Td>
                    <Td align="end" className="font-mono tabular-nums text-xs">{formatMoney(po.total_amount, currency)}</Td>
                    <Td><StatusText status={po.status} /></Td>
                  </tr>
                ))}
              </tbody>
            </TableShell>
          )}
        </Surface>
      </div>

      {/* Bottom Split: Low Stock + Recent GRNs */}
      <div className="grid grid-cols-1 xl:grid-cols-2 gap-6">
        <Surface className="overflow-hidden">
          <div className="px-5 py-4 border-b border-slate-200 flex items-center justify-between">
            <h3 className="text-sm font-semibold text-slate-900">{t(lang, 'lowStockWatchlist')}</h3>
            {can('inventory.view') && (
              <Button variant="ghost" size="sm" onClick={() => onNavigate('inventory')}>
                {lang === 'en' ? 'Open Store' : 'فتح المستودع'}
              </Button>
            )}
          </div>
          {data.low_stock_items.length === 0 ? (
            <EmptyState
              title={lang === 'en' ? 'No low stock alerts' : 'لا توجد تنبيهات انخفاض مخزون'}
              description={lang === 'en' ? 'Products at or below their minimum stock level appear here automatically.' : 'تظهر المنتجات التي وصلت للحد الأدنى هنا تلقائياً.'}
            />
          ) : (
            <TableShell>
              <thead>
                <tr>
                  <Th>SKU</Th>
                  <Th>{t(lang, 'product')}</Th>
                  <Th align="end">{lang === 'en' ? 'Available' : 'المتاح'}</Th>
                  <Th align="end">{lang === 'en' ? 'Min Level' : 'الحد الأدنى'}</Th>
                </tr>
              </thead>
              <tbody>
                {data.low_stock_items.map((item) => (
                  <tr key={item.id} className="hover:bg-slate-50">
                    <Td className="font-mono text-xs">{item.sku}</Td>
                    <Td>{item.name}</Td>
                    <Td align="end" className="font-mono tabular-nums text-red-700 font-medium">{item.available_stock} {item.unit}</Td>
                    <Td align="end" className="font-mono tabular-nums text-slate-500">{item.min_stock_level} {item.unit}</Td>
                  </tr>
                ))}
              </tbody>
            </TableShell>
          )}
        </Surface>

        <Surface className="overflow-hidden">
          <div className="px-5 py-4 border-b border-slate-200 flex items-center justify-between">
            <h3 className="text-sm font-semibold text-slate-900">{t(lang, 'recentGRNs')}</h3>
            {can('grn.view') && (
              <Button variant="ghost" size="sm" onClick={() => onNavigate('grn')}>
                {lang === 'en' ? 'View GRNs' : 'عرض الاستلام'}
              </Button>
            )}
          </div>
          {data.recent_grns.length === 0 ? (
            <EmptyState
              title={lang === 'en' ? 'No goods receipts yet' : 'لا توجد سندات استلام بعد'}
              description={lang === 'en' ? 'Only confirmed GRNs increase Main Store inventory.' : 'فقط سندات الاستلام المؤكدة تزيد مخزون المستودع.'}
            />
          ) : (
            <TableShell>
              <thead>
                <tr>
                  <Th>GRN #</Th>
                  <Th>PO #</Th>
                  <Th>{t(lang, 'date')}</Th>
                  <Th>{t(lang, 'status')}</Th>
                </tr>
              </thead>
              <tbody>
                {data.recent_grns.map((g) => (
                  <tr key={g.id} className="hover:bg-slate-50">
                    <Td className="font-mono text-xs font-medium text-slate-900">{g.grn_number}</Td>
                    <Td className="font-mono text-xs">{g.po_number}</Td>
                    <Td className="text-xs text-slate-500 tabular-nums">{formatDate(g.received_date)}</Td>
                    <Td><StatusText status={g.status} /></Td>
                  </tr>
                ))}
              </tbody>
            </TableShell>
          )}
        </Surface>
      </div>
    </div>
  );
}
