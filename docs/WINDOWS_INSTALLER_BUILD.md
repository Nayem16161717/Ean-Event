# Building the Windows x64 Installer (.exe)

The repository includes the Electron desktop wrapper (`electron/main.ts`, `electron/preload.ts`) and NSIS Windows x64 configuration (`electron-builder.yml`).

> **Note:** Cloud preview sandboxes run Linux containers and cannot directly code-sign or output a Windows NSIS `.exe` binary inside the browser preview. Run the steps below on a Windows 10/11 build machine (or GitHub Actions `windows-latest` runner) to produce the installable `.exe`.

## Steps (Windows 10 / 11 with Node.js 22+)
```powershell
# 1. Install dependencies including Electron & electron-builder
npm install
npm install -D electron electron-builder

# 2. Build the React frontend & bundled Express/SQLite server
npm run build

# 3. Compile Electron TypeScript files
npx esbuild electron/main.ts --bundle --platform=node --external:electron --outfile=electron/dist/main.js
npx esbuild electron/preload.ts --bundle --platform=node --external:electron --outfile=electron/dist/preload.js

# 4. Package the Windows x64 NSIS installer (.exe)
npx electron-builder --win nsis --x64
```

The installer will be output to:
`release/Mizan-ERP-Setup-1.0.0-x64.exe`

On installation, user data persists inside `%APPDATA%\Mizan ERP\erp_data\mizan_erp.sqlite` and is preserved across app updates and uninstalls (`deleteAppDataOnUninstall: false`).
