/**
 * Mizan ERP — Standalone Offline Electron Main Process (Windows 10 / 11 x64)
 *
 * Launches the bundled local Express + SQLite backend inside %APPDATA%\Mizan ERP\erp_data
 * and loads the standalone ERP desktop window directly (100% offline — never opens a browser).
 */
import path from 'node:path';
import fs from 'node:fs';
import { app, BrowserWindow, dialog, shell } from 'electron';
import { spawn, type ChildProcess } from 'node:child_process';

let mainWindow: BrowserWindow | null = null;
let serverProcess: ChildProcess | null = null;

const SERVER_PORT = 38421;
const SERVER_URL = `http://127.0.0.1:${SERVER_PORT}`;
const userDataDir = app.getPath('userData');
const dataDir = path.join(userDataDir, 'erp_data');
const dbPath = path.join(dataDir, 'mizan_erp.sqlite');
const logPath = path.join(dataDir, 'startup.log');

// Ensure single instance on the computer
const gotLock = app.requestSingleInstanceLock();
if (!gotLock) {
  app.quit();
} else {
  app.on('second-instance', () => {
    if (mainWindow) {
      if (mainWindow.isMinimized()) mainWindow.restore();
      mainWindow.focus();
    }
  });
}

function ensureStorageDirs() {
  for (const dir of [dataDir, path.join(dataDir, 'backups'), path.join(dataDir, 'uploads')]) {
    if (!fs.existsSync(dir)) {
      fs.mkdirSync(dir, { recursive: true });
    }
  }
}

function appendLog(msg: string) {
  try {
    fs.appendFileSync(logPath, `[${new Date().toISOString()}] ${msg}\n`);
  } catch {
    // ignore log write failures
  }
}

function waitForHealth(timeoutMs = 15000): Promise<void> {
  const start = Date.now();
  return new Promise((resolve, reject) => {
    const attempt = async () => {
      try {
        const res = await fetch(`${SERVER_URL}/api/health`);
        if (res.ok) {
          resolve();
          return;
        }
      } catch {
        // server still booting
      }
      if (Date.now() - start > timeoutMs) {
        reject(new Error(`Local ERP server did not start within ${timeoutMs / 1000}s. Check ${logPath}`));
        return;
      }
      setTimeout(attempt, 250);
    };
    attempt();
  });
}

async function startLocalServer(): Promise<void> {
  const appRoot = app.getAppPath();
  const serverEntry = path.join(appRoot, 'dist-server', 'server.mjs');
  const distDir = path.join(appRoot, 'dist');

  if (!fs.existsSync(serverEntry)) {
    throw new Error(`Bundled ERP server not found at ${serverEntry}`);
  }

  appendLog(`Starting local server: ${serverEntry} (dist: ${distDir}, db: ${dbPath})`);

  serverProcess = spawn(process.execPath, [serverEntry], {
    cwd: appRoot,
    env: {
      ...process.env,
      ELECTRON_RUN_AS_NODE: '1',
      NODE_ENV: 'production',
      PORT: String(SERVER_PORT),
      ERP_DATA_DIR: dataDir,
      SQLITE_DB_PATH: dbPath,
      ERP_DIST_DIR: distDir,
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });

  serverProcess.stdout?.on('data', (chunk: Buffer) => {
    appendLog(`STDOUT: ${chunk.toString().trim()}`);
  });
  serverProcess.stderr?.on('data', (chunk: Buffer) => {
    appendLog(`STDERR: ${chunk.toString().trim()}`);
  });
  serverProcess.on('exit', (code) => {
    appendLog(`Local server exited with code ${code}`);
  });

  await waitForHealth(20000);
}

async function createWindow() {
  ensureStorageDirs();
  await startLocalServer();

  mainWindow = new BrowserWindow({
    width: 1440,
    height: 900,
    minWidth: 1024,
    minHeight: 700,
    title: 'Mizan ERP',
    show: false,
    webPreferences: {
      preload: path.join(__dirname, 'preload.cjs'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
    },
  });

  mainWindow.setMenuBarVisibility(false);

  // Never let internal ERP navigation open the external browser
  mainWindow.webContents.setWindowOpenHandler(({ url }) => {
    if (url.startsWith(SERVER_URL)) {
      return { action: 'allow' };
    }
    shell.openExternal(url);
    return { action: 'deny' };
  });

  mainWindow.once('ready-to-show', () => {
    mainWindow?.show();
  });

  await mainWindow.loadURL(SERVER_URL);

  mainWindow.on('closed', () => {
    mainWindow = null;
  });
}

function stopLocalServer() {
  if (serverProcess) {
    try {
      serverProcess.kill('SIGTERM');
    } catch {
      // ignore
    }
    serverProcess = null;
  }
}

app.whenReady().then(createWindow).catch((err) => {
  appendLog(`FATAL: ${err instanceof Error ? err.stack || err.message : String(err)}`);
  dialog.showErrorBox('Mizan ERP Startup Error', `${String(err)}\n\nLog: ${logPath}`);
  stopLocalServer();
  app.quit();
});

app.on('before-quit', stopLocalServer);

app.on('window-all-closed', () => {
  stopLocalServer();
  if (process.platform !== 'darwin') {
    app.quit();
  }
});
