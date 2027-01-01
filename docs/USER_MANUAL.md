# Mizan ERP — User Manual

## Core Business Rules
- **Purchase Orders do NOT increase inventory.**
- **Payments do NOT increase inventory.**
- **Only Confirmed Goods Received Notes (GRN) increase Main Store stock.**
- Historical PO prices remain permanently frozen even if a product's catalog price changes later.
- Every critical action (approval, GRN confirmation, payment completion, reversal, stock adjustment, permission change) is recorded in the immutable Audit Log.

## Role Summary
- **Super Admin:** Unrestricted authority across all modules, roles, devices, backups, reversals, and system settings. Cannot be downgraded or removed by any Manager; at least one active Super Admin must always exist.
- **Manager:** Creates/manages ordinary users, creates & approves Purchase Orders, views reports and monitors GRNs and payments. Cannot modify Super Admin, permanently delete financial/stock histories, or confirm payments/GRNs unless explicitly granted.
- **Procurement User:** Creates Purchase Requests and Purchase Orders by selecting products from the catalog.
- **Accounts User:** Records partial or multiple payments against approved Purchase Orders with receipt attachments.
- **Store Keeper:** Receives goods partially or fully via GRN, logs damaged/rejected quantities, uploads delivery notes/invoices, and manages Main Store stock issues/transfers.
- **Viewer / Employee:** Read-only access to permitted records and reports.

## Partial Receiving Example
1. PO created and approved for **100 units**.
2. First delivery arrives: Store Keeper opens GRN, enters **70 accepted units** → Main Store stock increases by **70**, PO becomes **Partially Received**, remaining = **30**.
3. Second delivery arrives: Store Keeper opens GRN, enters **30 accepted units** → Main Store stock increases by **30**, PO becomes **Fully Received**.

## Partial Payments Example
1. PO total: **SAR 10,000**.
2. First payment recorded, approved, and completed: **SAR 4,000** → Outstanding balance = **SAR 6,000**.
3. Second payment recorded, approved, and completed: **SAR 6,000** → Outstanding balance = **SAR 0**.

## English / Arabic RTL Support
Click the language switch (`العربية` / `EN`) in the top bar at any time to flip the entire interface between English LTR and Arabic RTL.
