-- ============================================================================
-- Mizan ERP — Central Supabase PostgreSQL Schema, RLS & Atomic RPC Functions
-- Run this script once in your Supabase SQL Editor.
-- ============================================================================

create extension if not exists pgcrypto;

-- 1. Roles & Permissions
create table if not exists public.roles (
  role_key text primary key,
  label_en text not null,
  label_ar text not null,
  hierarchy_rank integer not null,
  is_system boolean not null default true
);

create table if not exists public.role_permissions (
  role_key text not null references public.roles(role_key) on delete cascade,
  permission_key text not null,
  primary key (role_key, permission_key)
);

-- 2. Company Settings
create table if not exists public.company_settings (
  id integer primary key check (id = 1),
  company_name text not null default 'Mizan Company',
  company_name_ar text not null default 'شركة ميزان',
  currency text not null default 'SAR',
  vat_number text not null default '',
  vat_rate numeric(5,2) not null default 15,
  allow_negative_stock boolean not null default false,
  require_payment_approval boolean not null default true,
  require_stock_issue_approval boolean not null default true,
  require_grn_approval boolean not null default true,
  backup_frequency_hours integer not null default 24,
  updated_at timestamptz not null default now()
);

-- 3. Organization
create table if not exists public.departments (
  id uuid primary key default gen_random_uuid(),
  code text unique not null,
  name text not null,
  name_ar text not null default '',
  manager_name text not null default '',
  version integer not null default 1,
  tx_id text unique,
  device_id text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create table if not exists public.projects (
  id uuid primary key default gen_random_uuid(),
  code text unique not null,
  name text not null,
  name_ar text not null default '',
  department_id uuid references public.departments(id) on delete set null,
  status text not null default 'active',
  version integer not null default 1,
  tx_id text unique,
  device_id text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create table if not exists public.employees (
  id uuid primary key default gen_random_uuid(),
  employee_code text unique not null,
  full_name text not null,
  email text not null default '',
  phone text not null default '',
  job_title text not null default '',
  department_id uuid references public.departments(id) on delete set null,
  project_id uuid references public.projects(id) on delete set null,
  status text not null default 'active',
  version integer not null default 1,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create table if not exists public.stores (
  id text primary key,
  code text unique not null,
  name text not null,
  name_ar text not null default '',
  location text not null default '',
  is_main boolean not null default false,
  status text not null default 'active',
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

-- 4. Users & Connected Devices
create table if not exists public.erp_users (
  id uuid primary key default gen_random_uuid(),
  auth_user_id uuid unique,
  username text unique not null,
  email text unique not null,
  full_name text not null,
  role text not null references public.roles(role_key),
  status text not null default 'active' check (status in ('active','suspended')),
  department_id uuid references public.departments(id) on delete set null,
  version integer not null default 1,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create table if not exists public.user_permission_overrides (
  user_id uuid not null references public.erp_users(id) on delete cascade,
  permission_key text not null,
  effect text not null check (effect in ('grant','revoke')),
  updated_at timestamptz not null default now(),
  primary key (user_id, permission_key)
);

create table if not exists public.devices (
  id uuid primary key default gen_random_uuid(),
  device_id text unique not null,
  device_name text not null,
  os_info text not null default '',
  fingerprint_hash text not null,
  registered_by uuid references public.erp_users(id),
  status text not null default 'active' check (status in ('active','revoked')),
  last_sync_at timestamptz,
  revoked_at timestamptz,
  created_at timestamptz not null default now()
);

-- 5. Catalog & Suppliers
create table if not exists public.suppliers (
  id uuid primary key default gen_random_uuid(),
  supplier_code text unique not null,
  name text not null,
  contact_person text not null default '',
  phone text not null default '',
  email text not null default '',
  address text not null default '',
  vat_number text not null default '',
  payment_terms text not null default 'Net 30',
  notes text not null default '',
  status text not null default 'active',
  version integer not null default 1,
  tx_id text unique,
  device_id text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create table if not exists public.products (
  id uuid primary key default gen_random_uuid(),
  sku text unique not null,
  name text not null,
  name_ar text not null default '',
  category text not null default '',
  unit text not null default 'pcs',
  standard_price numeric(14,2) not null default 0 check (standard_price >= 0),
  supplier_id uuid references public.suppliers(id) on delete set null,
  image_url text not null default '',
  barcode text not null default '',
  min_stock_level numeric(14,2) not null default 0,
  status text not null default 'active',
  description text not null default '',
  version integer not null default 1,
  tx_id text unique,
  device_id text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

-- 6. Procurement, GRN & Payments
create table if not exists public.purchase_orders (
  id uuid primary key default gen_random_uuid(),
  po_number text unique not null,
  order_date date not null default current_date,
  supplier_id uuid not null references public.suppliers(id),
  department_id uuid references public.departments(id) on delete set null,
  project_id uuid references public.projects(id) on delete set null,
  store_id text not null references public.stores(id),
  total_amount numeric(14,2) not null default 0,
  status text not null default 'draft',
  notes text not null default '',
  created_by uuid not null references public.erp_users(id),
  approved_by uuid references public.erp_users(id),
  approved_at timestamptz,
  version integer not null default 1,
  tx_id text unique,
  device_id text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create table if not exists public.purchase_order_items (
  id uuid primary key default gen_random_uuid(),
  po_id uuid not null references public.purchase_orders(id) on delete cascade,
  product_id uuid not null references public.products(id),
  sku text not null,
  product_name text not null,
  unit text not null,
  quantity numeric(14,2) not null check (quantity > 0),
  unit_price numeric(14,2) not null check (unit_price >= 0),
  line_total numeric(14,2) not null check (line_total >= 0),
  received_qty numeric(14,2) not null default 0,
  damaged_qty numeric(14,2) not null default 0,
  rejected_qty numeric(14,2) not null default 0
);

create table if not exists public.goods_receipts (
  id uuid primary key default gen_random_uuid(),
  grn_number text unique not null,
  po_id uuid not null references public.purchase_orders(id),
  store_id text not null references public.stores(id),
  received_date date not null default current_date,
  delivery_note_ref text not null default '',
  invoice_ref text not null default '',
  attachment_url text not null default '',
  status text not null default 'draft',
  idempotency_key text unique not null,
  received_by uuid not null references public.erp_users(id),
  confirmed_by uuid references public.erp_users(id),
  confirmed_at timestamptz,
  version integer not null default 1,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create table if not exists public.payments (
  id uuid primary key default gen_random_uuid(),
  payment_number text unique not null,
  po_id uuid not null references public.purchase_orders(id),
  supplier_id uuid not null references public.suppliers(id),
  payment_date date not null default current_date,
  amount numeric(14,2) not null check (amount > 0),
  method text not null,
  transaction_ref text not null default '',
  approval_status text not null default 'pending',
  payment_status text not null default 'draft',
  idempotency_key text unique not null,
  recorded_by uuid not null references public.erp_users(id),
  approved_by uuid references public.erp_users(id),
  completed_by uuid references public.erp_users(id),
  completed_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

-- 7. Incremental Sync Event Log (Monotonic cursor_id!)
create table if not exists public.sync_events (
  cursor_id bigserial primary key,
  tx_id text unique not null,
  device_id text not null,
  entity_type text not null,
  entity_id text not null,
  operation text not null,
  payload jsonb not null,
  base_version integer not null default 1,
  created_by uuid references public.erp_users(id),
  created_at timestamptz not null default now()
);

-- 8. Immutable Audit Logs
create table if not exists public.audit_logs (
  id uuid primary key default gen_random_uuid(),
  user_id uuid references public.erp_users(id),
  user_name text not null,
  user_role text not null,
  device_id text not null,
  action text not null,
  module text not null,
  record_id text not null default '',
  previous_value jsonb,
  new_value jsonb,
  approval_details text,
  created_at timestamptz not null default now()
);

-- 9. Super Admin Protection Trigger (Prevents deleting/downgrading last active Super Admin)
create or replace function public.protect_super_admin()
returns trigger language plpgsql as $$
begin
  if (tg_op = 'DELETE' and old.role = 'super_admin') then
    if (select count(*) from public.erp_users where role = 'super_admin' and status = 'active' and id <> old.id) = 0 then
      raise exception 'At least one active Super Admin must remain.';
    end if;
  elsif (tg_op = 'UPDATE' and old.role = 'super_admin' and (new.role <> 'super_admin' or new.status <> 'active')) then
    if (select count(*) from public.erp_users where role = 'super_admin' and status = 'active' and id <> old.id) = 0 then
      raise exception 'Cannot downgrade or suspend the last active Super Admin.';
    end if;
  end if;
  return coalesce(new, old);
end;
$$;

drop trigger if exists trg_protect_super_admin on public.erp_users;
create trigger trg_protect_super_admin
before update or delete on public.erp_users
for each row execute function public.protect_super_admin();

-- 10. Enable Row Level Security (RLS) on every table
alter table public.company_settings enable row level security;
alter table public.erp_users enable row level security;
alter table public.user_permission_overrides enable row level security;
alter table public.devices enable row level security;
alter table public.suppliers enable row level security;
alter table public.products enable row level security;
alter table public.purchase_orders enable row level security;
alter table public.purchase_order_items enable row level security;
alter table public.goods_receipts enable row level security;
alter table public.payments enable row level security;
alter table public.sync_events enable row level security;
alter table public.audit_logs enable row level security;

-- Helper: Check effective permission inside PostgreSQL RLS
create or replace function public.has_erp_permission(perm text)
returns boolean language sql stable security definer as $$
  select exists (
    select 1 from public.erp_users u
    where u.auth_user_id = auth.uid()
      and u.status = 'active'
      and (
        u.role = 'super_admin'
        or exists (
          select 1 from public.role_permissions rp
          where rp.role_key = u.role and rp.permission_key = perm
        )
        or exists (
          select 1 from public.user_permission_overrides ov
          where ov.user_id = u.id and ov.permission_key = perm and ov.effect = 'grant'
        )
      )
      and not exists (
        select 1 from public.user_permission_overrides ov
        where ov.user_id = u.id and ov.permission_key = perm and ov.effect = 'revoke'
      )
  );
$$;

-- Example strict RLS policies (service_role bypasses for trusted backend sync)
create policy "products_read" on public.products for select using (public.has_erp_permission('products.view'));
create policy "products_write" on public.products for insert with check (public.has_erp_permission('products.create'));
create policy "products_update" on public.products for update using (public.has_erp_permission('products.edit'));
create policy "po_read" on public.purchase_orders for select using (public.has_erp_permission('po.view'));
create policy "po_create" on public.purchase_orders for insert with check (public.has_erp_permission('po.create'));
create policy "grn_read" on public.goods_receipts for select using (public.has_erp_permission('grn.view'));
create policy "grn_create" on public.goods_receipts for insert with check (public.has_erp_permission('grn.receive'));
create policy "pay_read" on public.payments for select using (public.has_erp_permission('payments.view'));
create policy "pay_create" on public.payments for insert with check (public.has_erp_permission('payments.record'));
create policy "audit_read" on public.audit_logs for select using (public.has_erp_permission('audit.view'));
create policy "sync_read" on public.sync_events for select using (auth.role() = 'authenticated');
create policy "sync_insert" on public.sync_events for insert with check (auth.role() = 'authenticated');
