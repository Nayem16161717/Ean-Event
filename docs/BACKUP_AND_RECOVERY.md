# Mizan ERP — Backup, Restore & Device Recovery

## Local SQLite Backups
1. Open **Backup & Restore** (Super Admin only).
2. Click **Create Manual Backup** to produce an atomic WAL-checkpointed SQLite snapshot (`.sqlite`) inside `./data/backups/` (or `%APPDATA%\Mizan ERP\erp_data\backups\` on Windows desktop).
3. Click **Download** on any backup entry to copy it to an external drive, NAS, or encrypted cloud storage.
4. Configure backup frequency in **Settings & Desktop**.

## Restoring from Backup
1. Open **Backup & Restore**.
2. Click **Restore** next to the verified backup file.
3. Mizan ERP automatically creates a `pre_restore` safety backup of your current database before restoring.
4. Sign back in after restore completes.

## Warning: Unsynchronized Local Changes
Before replacing, formatting, or retiring any computer, open **Sync & Devices** and **Backup & Restore** to verify that **Pending Uploads = 0**. Changes stored only on a damaged computer that were never synced to Supabase or backed up externally may be permanently lost.

## Replacing a Damaged Computer
1. Install Mizan ERP on the replacement Windows PC.
2. Sign in with an authorized account (new Device ID is automatically issued — copying an old PC's `.device_identity.json` triggers regeneration if hardware signature differs).
3. Run **Sync & Devices → Full Snapshot / Sync Now** to download the latest company data from Supabase.
4. Super Admin opens **Sync & Devices**, reviews the old computer entry, and clicks **Revoke** to permanently invalidate its sessions.
