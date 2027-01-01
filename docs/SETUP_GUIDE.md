# Mizan ERP — Supabase Setup & Environment Guide

## 1. Create Your Supabase Project
1. Sign in to Supabase and create a new PostgreSQL project.
2. Open **SQL Editor → New Query**.
3. Copy and paste the full contents of `supabase/schema.sql` and execute it.
4. Confirm all tables, the `protect_super_admin` trigger, and Row Level Security (RLS) policies were created without errors.

## 2. Configure Environment Variables
Copy `.env.example` to `.env` on the server / host computer (never commit `.env` to Git):

```env
SQLITE_DB_PATH=./data/mizan_erp.sqlite
SUPABASE_URL=https://YOUR-PROJECT.supabase.co
SUPABASE_SERVICE_ROLE_KEY=YOUR_SERVICE_ROLE_KEY
ERP_ADMIN_BOOTSTRAP_PASSCODE=OPTIONAL_ONE_TIME_SETUP_PASSCODE
```

**Security Note:** `SUPABASE_SERVICE_ROLE_KEY` must remain strictly on the server/desktop backend environment — never prefix it with `VITE_` and never expose it to browser JavaScript.

## 3. Initial Super Admin Account Setup
1. Start Mizan ERP for the first time with an empty local SQLite database.
2. The application automatically displays the **Initial Super Admin Setup** screen.
3. Enter your Company Name (English & Arabic), Currency (e.g., `SAR`), Super Admin Full Name, Username, Email, and a strong password (min 8 characters).
4. If `ERP_ADMIN_BOOTSTRAP_PASSCODE` is set in `.env`, enter it to authorize the one-time setup.
5. Once claimed, the bootstrap endpoint permanently locks on the server. All subsequent accounts are created inside **Users & Permissions**.
