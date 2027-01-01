import React, { useEffect, useState, useCallback } from 'react';
import { Download, FileSpreadsheet, Plus } from 'lucide-react';
import { api, exportRowsToExcel, exportRowsToPdf } from '../lib/api';
import { t } from '../lib/i18n';
import type { AuthUser, Department, Employee, Language, Project, StoreLocation } from '../shared/types';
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
  Th,
} from '../components/ui';

const REPORT_TYPES = [
  { key: 'current_stock', labelEn: 'Current Stock', labelAr: 'المخزون الحالي' },
  { key: 'low_stock', labelEn: 'Low Stock', labelAr: 'انخفاض المخزون' },
  { key: 'purchase_orders', labelEn: 'Purchase Orders', labelAr: 'أوامر الشراء' },
  { key: 'pending_orders', labelEn: 'Pending Orders', labelAr: 'الأوامر المعلقة' },
  { key: 'partial_orders', labelEn: 'Partially Received Orders', labelAr: 'المستلمة جزئياً' },
  { key: 'full_orders', labelEn: 'Fully Received Orders', labelAr: 'المستلمة بالكامل' },
  { key: 'grn_history', labelEn: 'Goods Receiving History', labelAr: 'سجل الاستلام' },
  { key: 'supplier_balances', labelEn: 'Supplier Balances', labelAr: 'أرصدة الموردين' },
  { key: 'payments', labelEn: 'Payments & Outstanding', labelAr: 'المدفوعات' },
  { key: 'department_stock', labelEn: 'Department-wise Stock', labelAr: 'مخزون الأقسام' },
  { key: 'project_stock', labelEn: 'Project-wise Stock', labelAr: 'مخزون المشاريع' },
  { key: 'stock_movement', labelEn: 'Stock Movement History', labelAr: 'حركة المخزون' },
  { key: 'user_activity', labelEn: 'User Activity Log', labelAr: 'نشاط المستخدمين' },
];

export function ReportsView({
  user,
  lang,
  companyName,
  notify,
}: {
  user: AuthUser;
  lang: Language;
  companyName: string;
  notify: (type: 'success' | 'error' | 'info', text: string) => void;
}) {
  const canExport = user.role === 'super_admin' || user.permissions.includes('reports.export');
  const [activeKey, setActiveKey] = useState('current_stock');
  const [rows, setRows] = useState<Array<Record<string, unknown>>>([]);
  const [loading, setLoading] = useState(false);

  const load = useCallback(async (key: string) => {
    setLoading(true);
    try {
      const res = await api<{ rows: Array<Record<string, unknown>> }>(`/reports/${key}`);
      setRows(res.rows);
    } catch (err) {
      notify('error', err instanceof Error ? err.message : 'Failed to load report.');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    load(activeKey);
  }, [activeKey, load]);

  const activeDef = REPORT_TYPES.find((r) => r.key === activeKey)!;
  const cols = rows.length > 0 ? Object.keys(rows[0]) : [];

  return (
    <div className="space-y-5">
      <SectionHeader
        title={t(lang, 'navReports')}
        subtitle={lang === 'en' ? 'Real-time operational and financial reports backed by SQLite with PDF and Excel exports.' : 'تقارير تشغيلية ومالية مباشرة مع التصدير إلى PDF و Excel.'}
        action={
          canExport ? (
            <div className="flex items-center gap-2">
              <Button variant="secondary" size="sm" onClick={() => exportRowsToExcel(activeDef.labelEn, rows)}>
                <FileSpreadsheet className="w-4 h-4" />
                <span>{t(lang, 'exportExcel')}</span>
              </Button>
              <Button variant="primary" size="sm" onClick={() => exportRowsToPdf(activeDef.labelEn, rows, companyName)}>
                <Download className="w-4 h-4" />
                <span>{t(lang, 'exportPdf')}</span>
              </Button>
            </div>
          ) : undefined
        }
      />

      <div className="grid grid-cols-1 lg:grid-cols-12 gap-5">
        <Surface className="lg:col-span-3 p-2 h-fit">
          <div className="flex flex-col gap-0.5">
            {REPORT_TYPES.map((rt) => (
              <button
                key={rt.key}
                onClick={() => setActiveKey(rt.key)}
                className={`text-start px-3 py-2 rounded-md text-xs font-medium transition-colors cursor-pointer ${
                  activeKey === rt.key
                    ? 'bg-blue-50 text-blue-800'
                    : 'text-slate-700 hover:bg-slate-50'
                }`}
              >
                {lang === 'ar' ? rt.labelAr : rt.labelEn}
              </button>
            ))}
          </div>
        </Surface>

        <Surface className="lg:col-span-9 overflow-hidden">
          <div className="px-5 py-3.5 border-b border-slate-200 flex items-center justify-between">
            <h3 className="text-sm font-semibold text-slate-900">
              {lang === 'ar' ? activeDef.labelAr : activeDef.labelEn}
            </h3>
            <span className="text-xs font-mono text-slate-500">{rows.length} rows</span>
          </div>
          {loading ? (
            <div className="p-8 text-sm text-slate-500">Generating report...</div>
          ) : rows.length === 0 ? (
            <EmptyState
              title="No data for this report yet"
              description="Transactions recorded in the ERP modules will appear here automatically."
            />
          ) : (
            <TableShell>
              <thead>
                <tr>
                  {cols.map((c) => (
                    <Th key={c}>{c.replace(/_/g, ' ').replace(/\b\w/g, (ch) => ch.toUpperCase())}</Th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {rows.map((r, i) => (
                  <tr key={i} className="hover:bg-slate-50">
                    {cols.map((c) => (
                      <Td key={c} className="text-xs font-mono tabular-nums whitespace-nowrap">
                        {String(r[c] ?? '—')}
                      </Td>
                    ))}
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

export function OrganizationView({
  user,
  lang,
  notify,
}: {
  user: AuthUser;
  lang: Language;
  notify: (type: 'success' | 'error' | 'info', text: string) => void;
}) {
  const canManage = user.role === 'super_admin' || user.permissions.includes('org.manage');
  const canSettings = user.role === 'super_admin' || user.permissions.includes('settings.manage');
  const [tab, setTab] = useState<'departments' | 'projects' | 'employees' | 'stores'>('departments');
  const [departments, setDepartments] = useState<Department[]>([]);
  const [projects, setProjects] = useState<Project[]>([]);
  const [employees, setEmployees] = useState<Employee[]>([]);
  const [stores, setStores] = useState<StoreLocation[]>([]);
  const [modalOpen, setModalOpen] = useState(false);

  // Generic modal fields
  const [name, setName] = useState('');
  const [nameAr, setNameAr] = useState('');
  const [extra1, setExtra1] = useState('');
  const [extra2, setExtra2] = useState('');
  const [deptId, setDeptId] = useState('');
  const [projId, setProjId] = useState('');

  const load = useCallback(async () => {
    const [d, p, e, s] = await Promise.all([
      api<{ departments: Department[] }>('/org/departments'),
      api<{ projects: Project[] }>('/org/projects'),
      api<{ employees: Employee[] }>('/org/employees'),
      api<{ stores: StoreLocation[] }>('/org/stores'),
    ]);
    setDepartments(d.departments);
    setProjects(p.projects);
    setEmployees(e.employees);
    setStores(s.stores);
  }, []);

  useEffect(() => {
    load().catch(() => {});
  }, [load]);

  async function handleSave(e: React.FormEvent) {
    e.preventDefault();
    try {
      if (tab === 'departments') {
        await api('/org/departments', { method: 'POST', body: JSON.stringify({ name, name_ar: nameAr, manager_name: extra1 }) });
      } else if (tab === 'projects') {
        await api('/org/projects', { method: 'POST', body: JSON.stringify({ name, name_ar: nameAr, department_id: deptId || null }) });
      } else if (tab === 'employees') {
        await api('/org/employees', {
          method: 'POST',
          body: JSON.stringify({ full_name: name, job_title: extra1, phone: extra2, department_id: deptId || null, project_id: projId || null }),
        });
      } else if (tab === 'stores') {
        await api('/org/stores', { method: 'POST', body: JSON.stringify({ code: extra1, name, name_ar: nameAr, location: extra2 }) });
      }
      setModalOpen(false);
      setName(''); setNameAr(''); setExtra1(''); setExtra2(''); setDeptId(''); setProjId('');
      notify('success', 'Record created.');
      load();
    } catch (err) {
      notify('error', err instanceof Error ? err.message : 'Create failed.');
    }
  }

  return (
    <div className="space-y-5">
      <SectionHeader
        title={t(lang, 'navOrg')}
        subtitle={lang === 'en' ? 'Company departments, active projects, employees, and store locations.' : 'أقسام الشركة والمشاريع والموظفون ومواقع المستودعات.'}
        action={
          ((tab === 'stores' && canSettings) || (tab !== 'stores' && canManage)) ? (
            <Button variant="primary" size="sm" onClick={() => setModalOpen(true)}>
              <Plus className="w-4 h-4" />
              <span>Add {tab.slice(0, -1)}</span>
            </Button>
          ) : undefined
        }
      />

      <div className="inline-flex items-center gap-1 p-1 bg-slate-100 rounded-md">
        {(['departments', 'projects', 'employees', 'stores'] as const).map((k) => (
          <button
            key={k}
            onClick={() => setTab(k)}
            className={`px-3 py-1.5 text-xs font-medium rounded capitalize cursor-pointer ${
              tab === k ? 'bg-white text-slate-900 shadow-xs' : 'text-slate-600'
            }`}
          >
            {k}
          </button>
        ))}
      </div>

      <Surface className="overflow-hidden">
        {tab === 'departments' && (
          departments.length === 0 ? <EmptyState title="No departments added" description="Departments organize purchase orders and stock issue requests." /> : (
            <TableShell>
              <thead><tr><Th>Code</Th><Th>Department</Th><Th>Arabic Name</Th><Th>Manager</Th></tr></thead>
              <tbody>{departments.map((d) => <tr key={d.id}><Td className="font-mono text-xs">{d.code}</Td><Td className="font-medium">{d.name}</Td><Td dir="rtl">{d.name_ar || '—'}</Td><Td>{d.manager_name || '—'}</Td></tr>)}</tbody>
            </TableShell>
          )
        )}
        {tab === 'projects' && (
          projects.length === 0 ? <EmptyState title="No projects added" description="Track project-wise procurement and stock consumption." /> : (
            <TableShell>
              <thead><tr><Th>Code</Th><Th>Project</Th><Th>Department</Th><Th>Status</Th></tr></thead>
              <tbody>{projects.map((p) => <tr key={p.id}><Td className="font-mono text-xs">{p.code}</Td><Td className="font-medium">{p.name}</Td><Td>{p.department_name || '—'}</Td><Td><StatusText status={p.status} /></Td></tr>)}</tbody>
            </TableShell>
          )
        )}
        {tab === 'employees' && (
          employees.length === 0 ? <EmptyState title="No employees registered" description="Maintain employee directory separate from ERP login accounts." /> : (
            <TableShell>
              <thead><tr><Th>Code</Th><Th>Full Name</Th><Th>Job Title</Th><Th>Department</Th><Th>Phone</Th><Th>Status</Th></tr></thead>
              <tbody>{employees.map((e) => <tr key={e.id}><Td className="font-mono text-xs">{e.employee_code}</Td><Td className="font-medium">{e.full_name}</Td><Td>{e.job_title || '—'}</Td><Td>{e.department_name || '—'}</Td><Td className="font-mono text-xs">{e.phone || '—'}</Td><Td><StatusText status={e.status} /></Td></tr>)}</tbody>
            </TableShell>
          )
        )}
        {tab === 'stores' && (
          <TableShell>
            <thead><tr><Th>Code</Th><Th>Store Name</Th><Th>Arabic Name</Th><Th>Location</Th><Th>Type</Th></tr></thead>
            <tbody>{stores.map((s) => <tr key={s.id}><Td className="font-mono text-xs">{s.code}</Td><Td className="font-medium">{s.name}</Td><Td dir="rtl">{s.name_ar || '—'}</Td><Td>{s.location || '—'}</Td><Td className="text-xs">{s.is_main ? 'Main Store' : 'Branch Store'}</Td></tr>)}</tbody>
          </TableShell>
        )}
      </Surface>

      <Modal open={modalOpen} onClose={() => setModalOpen(false)} title={`Add ${tab.slice(0, -1)}`} width="max-w-md">
        <form onSubmit={handleSave} className="space-y-4">
          {tab === 'stores' && (
            <Field label="Store Code" required>
              <Input value={extra1} onChange={(e) => setExtra1(e.target.value.toUpperCase())} placeholder="SITE-01" required />
            </Field>
          )}
          <Field label={tab === 'employees' ? 'Full Name' : 'Name (English)'} required>
            <Input value={name} onChange={(e) => setName(e.target.value)} required />
          </Field>
          {tab !== 'employees' && (
            <Field label="Name (Arabic)">
              <Input value={nameAr} onChange={(e) => setNameAr(e.target.value)} dir="rtl" />
            </Field>
          )}
          {tab === 'departments' && (
            <Field label="Department Manager">
              <Input value={extra1} onChange={(e) => setExtra1(e.target.value)} />
            </Field>
          )}
          {tab === 'employees' && (
            <>
              <Field label="Job Title"><Input value={extra1} onChange={(e) => setExtra1(e.target.value)} /></Field>
              <Field label="Phone"><Input value={extra2} onChange={(e) => setExtra2(e.target.value)} /></Field>
            </>
          )}
          {(tab === 'projects' || tab === 'employees') && (
            <Field label="Department">
              <Select value={deptId} onChange={(e) => setDeptId(e.target.value)}>
                <option value="">None</option>
                {departments.map((d) => <option key={d.id} value={d.id}>{d.name}</option>)}
              </Select>
            </Field>
          )}
          {tab === 'employees' && (
            <Field label="Project">
              <Select value={projId} onChange={(e) => setProjId(e.target.value)}>
                <option value="">None</option>
                {projects.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
              </Select>
            </Field>
          )}
          {tab === 'stores' && (
            <Field label="Location"><Input value={extra2} onChange={(e) => setExtra2(e.target.value)} /></Field>
          )}
          <div className="flex justify-end gap-2">
            <Button variant="secondary" onClick={() => setModalOpen(false)}>{t(lang, 'cancel')}</Button>
            <Button type="submit" variant="primary">{t(lang, 'create')}</Button>
          </div>
        </form>
      </Modal>
    </div>
  );
}
