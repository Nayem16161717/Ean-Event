export type RoleKey =
  | 'super_admin'
  | 'manager'
  | 'procurement'
  | 'accounts'
  | 'store_keeper'
  | 'viewer';

export const ROLE_RANK: Record<RoleKey, number> = {
  super_admin: 100,
  manager: 80,
  procurement: 50,
  accounts: 50,
  store_keeper: 50,
  viewer: 10,
};

export interface PermissionDef {
  key: string;
  module: string;
  labelEn: string;
  labelAr: string;
  superAdminOnly?: boolean;
}

export const PERMISSIONS: PermissionDef[] = [
  // Products
  { key: 'products.view', module: 'Products', labelEn: 'View Products', labelAr: 'عرض المنتجات' },
  { key: 'products.create', module: 'Products', labelEn: 'Add Products', labelAr: 'إضافة منتجات' },
  { key: 'products.edit', module: 'Products', labelEn: 'Edit Products', labelAr: 'تعديل المنتجات' },
  { key: 'products.delete', module: 'Products', labelEn: 'Delete / Deactivate Products', labelAr: 'حذف أو تعطيل المنتجات' },

  // Suppliers
  { key: 'suppliers.view', module: 'Suppliers', labelEn: 'View Suppliers', labelAr: 'عرض الموردين' },
  { key: 'suppliers.manage', module: 'Suppliers', labelEn: 'Manage Suppliers', labelAr: 'إدارة الموردين' },

  // Purchase Orders
  { key: 'po.view', module: 'Purchase Orders', labelEn: 'View Purchase Orders', labelAr: 'عرض أوامر الشراء' },
  { key: 'po.create', module: 'Purchase Orders', labelEn: 'Create Purchase Orders', labelAr: 'إنشاء أوامر شراء' },
  { key: 'po.edit', module: 'Purchase Orders', labelEn: 'Edit Purchase Orders', labelAr: 'تعديل أوامر الشراء' },
  { key: 'po.approve', module: 'Purchase Orders', labelEn: 'Approve / Reject Purchase Orders', labelAr: 'اعتماد أو رفض أوامر الشراء' },
  { key: 'po.cancel', module: 'Purchase Orders', labelEn: 'Cancel / Close Purchase Orders', labelAr: 'إلغاء أو إغلاق أوامر الشراء' },

  // Goods Receiving
  { key: 'grn.view', module: 'Goods Receiving', labelEn: 'View Goods Receiving', labelAr: 'عرض سندات الاستلام' },
  { key: 'grn.receive', module: 'Goods Receiving', labelEn: 'Receive Goods (GRN)', labelAr: 'استلام البضائع' },
  { key: 'grn.approve', module: 'Goods Receiving', labelEn: 'Confirm Goods Receiving', labelAr: 'تأكيد استلام البضائع' },
  { key: 'grn.reverse', module: 'Goods Receiving', labelEn: 'Reverse / Adjust GRN', labelAr: 'عكس أو تعديل الاستلام', superAdminOnly: true },

  // Payments
  { key: 'payments.view', module: 'Payments', labelEn: 'View Payments', labelAr: 'عرض المدفوعات' },
  { key: 'payments.record', module: 'Payments', labelEn: 'Record Payments', labelAr: 'تسجيل المدفوعات' },
  { key: 'payments.approve', module: 'Payments', labelEn: 'Approve Payments', labelAr: 'اعتماد المدفوعات' },
  { key: 'payments.complete', module: 'Payments', labelEn: 'Mark Payment Completed', labelAr: 'تأكيد إتمام الدفع' },
  { key: 'payments.reverse', module: 'Payments', labelEn: 'Reverse Payments', labelAr: 'عكس المدفوعات', superAdminOnly: true },

  // Inventory
  { key: 'inventory.view', module: 'Inventory', labelEn: 'View Inventory', labelAr: 'عرض المخزون' },
  { key: 'inventory.adjust', module: 'Inventory', labelEn: 'Adjust Inventory', labelAr: 'تسوية المخزون' },
  { key: 'inventory.transfer', module: 'Inventory', labelEn: 'Issue / Transfer Stock', labelAr: 'صرف أو نقل المخزون' },
  { key: 'inventory.approve_issue', module: 'Inventory', labelEn: 'Approve Stock Issues', labelAr: 'اعتماد صرف المخزون' },

  // Reports
  { key: 'reports.view', module: 'Reports', labelEn: 'View Reports', labelAr: 'عرض التقارير' },
  { key: 'reports.export', module: 'Reports', labelEn: 'Export Reports (PDF / Excel)', labelAr: 'تصدير التقارير' },

  // Organization
  { key: 'org.view', module: 'Organization', labelEn: 'View Departments & Projects', labelAr: 'عرض الأقسام والمشاريع' },
  { key: 'org.manage', module: 'Organization', labelEn: 'Manage Employees & Departments', labelAr: 'إدارة الموظفين والأقسام' },

  // Users & Roles
  { key: 'users.view', module: 'Administration', labelEn: 'View Users', labelAr: 'عرض المستخدمين' },
  { key: 'users.create', module: 'Administration', labelEn: 'Create Users', labelAr: 'إنشاء مستخدمين' },
  { key: 'users.edit', module: 'Administration', labelEn: 'Edit Users', labelAr: 'تعديل المستخدمين' },
  { key: 'users.remove', module: 'Administration', labelEn: 'Suspend / Remove Users', labelAr: 'إيقاف أو حذف المستخدمين' },
  { key: 'roles.manage', module: 'Administration', labelEn: 'Manage Roles & Permissions', labelAr: 'إدارة الأدوار والصلاحيات', superAdminOnly: true },

  // System
  { key: 'devices.manage', module: 'System', labelEn: 'Manage Connected Devices', labelAr: 'إدارة الأجهزة المتصلة', superAdminOnly: true },
  { key: 'sync.manage', module: 'System', labelEn: 'Force Sync & Resolve Conflicts', labelAr: 'المزامنة وحل التعارضات' },
  { key: 'backup.manage', module: 'System', labelEn: 'Manage Backup & Restore', labelAr: 'النسخ الاحتياطي والاستعادة', superAdminOnly: true },
  { key: 'audit.view', module: 'System', labelEn: 'View Audit Logs', labelAr: 'عرض سجل التدقيق' },
  { key: 'settings.manage', module: 'System', labelEn: 'Manage System Settings', labelAr: 'إدارة إعدادات النظام', superAdminOnly: true },
  { key: 'system.override', module: 'System', labelEn: 'Override Restrictions (Audited)', labelAr: 'تجاوز القيود مع التوثيق', superAdminOnly: true },
];

export const ALL_PERMISSION_KEYS = PERMISSIONS.map((p) => p.key);

export const DEFAULT_ROLE_PERMISSIONS: Record<RoleKey, string[]> = {
  super_admin: [...ALL_PERMISSION_KEYS],
  manager: [
    'products.view',
    'products.create',
    'products.edit',
    'suppliers.view',
    'suppliers.manage',
    'po.view',
    'po.create',
    'po.edit',
    'po.approve',
    'po.cancel',
    'grn.view',
    'payments.view',
    'inventory.view',
    'inventory.approve_issue',
    'reports.view',
    'reports.export',
    'org.view',
    'org.manage',
    'users.view',
    'users.create',
    'users.edit',
    'users.remove',
    'audit.view',
  ],
  procurement: [
    'products.view',
    'suppliers.view',
    'po.view',
    'po.create',
    'po.edit',
    'grn.view',
    'inventory.view',
    'org.view',
    'reports.view',
  ],
  accounts: [
    'products.view',
    'suppliers.view',
    'po.view',
    'grn.view',
    'payments.view',
    'payments.record',
    'payments.approve',
    'reports.view',
    'reports.export',
    'org.view',
  ],
  store_keeper: [
    'products.view',
    'suppliers.view',
    'po.view',
    'grn.view',
    'grn.receive',
    'grn.approve',
    'payments.view',
    'inventory.view',
    'inventory.transfer',
    'reports.view',
    'org.view',
  ],
  viewer: [
    'products.view',
    'suppliers.view',
    'po.view',
    'grn.view',
    'payments.view',
    'inventory.view',
    'org.view',
    'reports.view',
  ],
};

export const ROLE_LABELS: Record<RoleKey, { en: string; ar: string }> = {
  super_admin: { en: 'Super Admin', ar: 'المدير الأعلى' },
  manager: { en: 'Manager', ar: 'مدير' },
  procurement: { en: 'Procurement User', ar: 'مستخدم المشتريات' },
  accounts: { en: 'Accounts User', ar: 'مستخدم الحسابات' },
  store_keeper: { en: 'Store Keeper', ar: 'أمين المستودع' },
  viewer: { en: 'Viewer / Employee', ar: 'مشاهد / موظف' },
};
