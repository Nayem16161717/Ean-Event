import type { RoleKey } from './permissions';

export type Language = 'en' | 'ar';

export interface AuthUser {
  id: string;
  username: string;
  email: string;
  full_name: string;
  role: RoleKey;
  status: 'active' | 'suspended';
  department_id: string | null;
  department_name?: string | null;
  permissions: string[];
  device_id: string;
  device_name: string;
  last_login_at: string | null;
  created_at: string;
}

export interface CompanySettings {
  id: number;
  company_name: string;
  company_name_ar: string;
  currency: string;
  vat_number: string;
  vat_rate: number;
  allow_negative_stock: number;
  require_payment_approval: number;
  require_stock_issue_approval: number;
  require_grn_approval: number;
  backup_frequency_hours: number;
  backup_directory: string;
  auto_sync_enabled: number;
  updated_at: string;
}

export interface Category {
  id: string;
  name: string;
  name_ar: string;
  description: string;
  created_at: string;
}

export interface Product {
  id: string;
  sku: string;
  name: string;
  name_ar: string;
  category_id: string | null;
  category_name?: string;
  unit: string;
  standard_price: number;
  supplier_id: string | null;
  supplier_name?: string;
  image_url: string;
  barcode: string;
  min_stock_level: number;
  status: 'active' | 'inactive';
  description: string;
  available_stock?: number;
  created_at: string;
  updated_at: string;
}

export interface Supplier {
  id: string;
  supplier_code: string;
  name: string;
  contact_person: string;
  phone: string;
  email: string;
  address: string;
  vat_number: string;
  payment_terms: string;
  notes: string;
  status: 'active' | 'inactive';
  total_po_amount?: number;
  total_paid?: number;
  balance?: number;
  po_count?: number;
  created_at: string;
  updated_at: string;
}

export interface Department {
  id: string;
  code: string;
  name: string;
  name_ar: string;
  manager_name: string;
  created_at: string;
}

export interface Project {
  id: string;
  code: string;
  name: string;
  name_ar: string;
  department_id: string | null;
  department_name?: string;
  status: 'active' | 'completed' | 'on_hold';
  created_at: string;
}

export interface Employee {
  id: string;
  employee_code: string;
  full_name: string;
  email: string;
  phone: string;
  job_title: string;
  department_id: string | null;
  department_name?: string;
  project_id: string | null;
  project_name?: string;
  status: 'active' | 'inactive';
  created_at: string;
}

export interface StoreLocation {
  id: string;
  code: string;
  name: string;
  name_ar: string;
  location: string;
  is_main: number;
  status: 'active' | 'inactive';
  created_at: string;
}

export interface PurchaseOrderItem {
  id: string;
  po_id: string;
  product_id: string;
  sku: string;
  product_name: string;
  product_name_ar: string;
  unit: string;
  quantity: number;
  unit_price: number;
  line_total: number;
  received_qty: number;
  damaged_qty: number;
  rejected_qty: number;
}

export type POStatus =
  | 'draft'
  | 'submitted'
  | 'approved'
  | 'partially_received'
  | 'fully_received'
  | 'closed'
  | 'rejected'
  | 'cancelled';

export interface PurchaseOrder {
  id: string;
  po_number: string;
  order_date: string;
  supplier_id: string;
  supplier_name?: string;
  department_id: string | null;
  department_name?: string;
  project_id: string | null;
  project_name?: string;
  store_id: string;
  store_name?: string;
  total_amount: number;
  paid_amount?: number;
  outstanding_amount?: number;
  status: POStatus;
  notes: string;
  created_by: string;
  created_by_name?: string;
  approved_by: string | null;
  approved_by_name?: string;
  approved_at: string | null;
  version: number;
  items?: PurchaseOrderItem[];
  created_at: string;
  updated_at: string;
}

export interface GoodsReceiptItem {
  id: string;
  grn_id: string;
  po_item_id: string;
  product_id: string;
  sku?: string;
  product_name?: string;
  unit?: string;
  ordered_qty: number;
  prev_received_qty: number;
  received_qty: number;
  damaged_qty: number;
  rejected_qty: number;
  unit_cost: number;
}

export interface GoodsReceipt {
  id: string;
  grn_number: string;
  po_id: string;
  po_number?: string;
  supplier_name?: string;
  store_id: string;
  store_name?: string;
  received_date: string;
  delivery_note_ref: string;
  invoice_ref: string;
  attachment_name: string;
  attachment_url: string;
  notes: string;
  status: 'draft' | 'confirmed' | 'reversed';
  idempotency_key: string;
  received_by: string;
  received_by_name?: string;
  confirmed_by: string | null;
  confirmed_by_name?: string;
  confirmed_at: string | null;
  items?: GoodsReceiptItem[];
  created_at: string;
}

export interface PaymentRecord {
  id: string;
  payment_number: string;
  po_id: string;
  po_number?: string;
  po_total?: number;
  supplier_id: string;
  supplier_name?: string;
  payment_date: string;
  amount: number;
  method: string;
  transaction_ref: string;
  attachment_name: string;
  attachment_url: string;
  notes: string;
  approval_status: 'pending' | 'approved' | 'rejected';
  payment_status: 'draft' | 'completed' | 'reversed';
  idempotency_key: string;
  recorded_by: string;
  recorded_by_name?: string;
  approved_by: string | null;
  approved_by_name?: string;
  completed_by: string | null;
  completed_at: string | null;
  created_at: string;
}

export interface InventoryBalance {
  id: string;
  store_id: string;
  store_name: string;
  product_id: string;
  sku: string;
  product_name: string;
  product_name_ar: string;
  category_name: string;
  unit: string;
  min_stock_level: number;
  standard_price: number;
  opening_stock: number;
  received_stock: number;
  issued_stock: number;
  transferred_in: number;
  transferred_out: number;
  adjustments: number;
  available_stock: number;
  updated_at: string;
}

export interface StockLedgerEntry {
  id: string;
  store_id: string;
  store_name?: string;
  product_id: string;
  sku?: string;
  product_name?: string;
  movement_type: string;
  quantity_delta: number;
  balance_after: number;
  reference_type: string;
  reference_id: string;
  reference_number: string;
  notes: string;
  created_by_name?: string;
  created_at: string;
}

export interface StockRequest {
  id: string;
  request_number: string;
  request_type: 'issue' | 'transfer';
  from_store_id: string;
  from_store_name?: string;
  to_store_id: string | null;
  to_store_name?: string;
  department_id: string | null;
  department_name?: string;
  project_id: string | null;
  project_name?: string;
  status: 'draft' | 'pending' | 'approved' | 'issued' | 'rejected' | 'cancelled';
  notes: string;
  requested_by: string;
  requested_by_name?: string;
  approved_by: string | null;
  approved_by_name?: string;
  issued_by: string | null;
  received_by_name: string;
  items?: Array<{
    id: string;
    product_id: string;
    sku?: string;
    product_name?: string;
    unit?: string;
    requested_qty: number;
    issued_qty: number;
  }>;
  created_at: string;
}

export interface AuditLog {
  id: string;
  user_id: string | null;
  user_name: string;
  user_role: string;
  device_id: string;
  action: string;
  module: string;
  record_id: string;
  previous_value: string | null;
  new_value: string | null;
  approval_details: string | null;
  created_at: string;
}

export interface DeviceRecord {
  id: string;
  device_id: string;
  device_name: string;
  os_info: string;
  registered_by: string;
  registered_by_name?: string;
  status: 'active' | 'revoked';
  last_sync_at: string | null;
  last_seen_at: string;
  pending_uploads?: number;
  created_at: string;
}

export interface SyncStatus {
  online: boolean;
  cloud_configured: boolean;
  last_sync_at: string | null;
  sync_cursor: number;
  pending_uploads: number;
  pending_downloads: number;
  conflicts_count: number;
  failed_count: number;
  local_db_path: string;
  local_db_size_bytes: number;
  device_id: string;
  device_name: string;
}

export interface SyncQueueItem {
  id: string;
  tx_id: string;
  device_id: string;
  entity_type: string;
  entity_id: string;
  operation: string;
  payload: string;
  base_version: number;
  status: 'pending' | 'synced' | 'conflict' | 'failed';
  retry_count: number;
  error_message: string | null;
  created_at: string;
  synced_at: string | null;
}

export interface BackupRecord {
  id: string;
  filename: string;
  file_path: string;
  size_bytes: number;
  backup_type: 'manual' | 'auto' | 'pre_restore';
  status: 'completed' | 'failed';
  pending_unsynced_count: number;
  created_by_name: string;
  notes: string;
  created_at: string;
}

export interface NotificationItem {
  id: string;
  title: string;
  title_ar: string;
  message: string;
  type: 'info' | 'warning' | 'error' | 'success';
  module: string;
  record_id: string | null;
  is_read: number;
  created_at: string;
}

export interface UserRecord {
  id: string;
  username: string;
  email: string;
  full_name: string;
  role: RoleKey;
  status: 'active' | 'suspended';
  department_id: string | null;
  department_name?: string | null;
  last_login_at: string | null;
  created_at: string;
  overrides?: Array<{ permission_key: string; effect: 'grant' | 'revoke' }>;
  effective_permissions?: string[];
}

export interface P2PPeer {
  peer_url: string;
  device_id: string | null;
  device_name: string | null;
  last_seen_at: string | null;
  last_block_index: number;
  last_error: string | null;
  status: 'online' | 'offline' | 'unauthorized';
  source: 'manual' | 'lan_discovery' | 'gossip';
}

export interface LedgerBlock {
  block_index: number;
  tx_id: string;
  prev_hash: string;
  block_hash: string;
  origin_device_id: string;
  entity_type: string;
  entity_id: string;
  operation: string;
  created_at: string;
  row_count?: number;
}

export interface P2PChainVerification {
  valid: boolean;
  total_blocks: number;
  head_hash: string;
  broken_at: number | null;
  reason: string | null;
}

export interface P2PNodeStatus {
  node_enabled: boolean;
  lan_discovery_enabled: boolean;
  lan_discovery_active: boolean;
  network_id: string;
  device_id: string;
  device_name: string;
  port: number;
  lan_urls: string[];
  chain_height: number;
  head_hash: string;
  peers_total: number;
  peers_online: number;
  last_verification: P2PChainVerification;
}

