# Mizan ERP — Multi-Computer Installation Guide

1. Provision your central **Supabase PostgreSQL** database using `supabase/schema.sql`.
2. Install the Windows x64 installer (`Mizan-ERP-Setup-x64.exe`) on every authorized workstation (Windows 10 / Windows 11).
3. On each computer, ensure the `.env` configuration points to the same central `SUPABASE_URL` (server-side backend).
4. First authorized login on each computer registers a unique **Device ID** (`DEV-XXXXXXXXXXXX`), binds it to the machine's hardware signature, and downloads the full authorized company dataset into local SQLite.
5. After initial download, every workstation operates smoothly even during internet outages:
   - Permitted local changes are queued with unique transaction IDs (`tx_id`).
   - When connectivity resumes, **Sync Now** (or auto-sync) uploads only pending events and pulls only incremental changes after the stored cursor (`cursor_id`).
   - Conflicting updates are flagged for explicit resolution instead of silently overwriting each other.
6. Super Admin can inspect, revoke, or reactivate any computer from **Sync & Devices**.
