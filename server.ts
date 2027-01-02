import 'dotenv/config';
import path from 'node:path';
import fs from 'node:fs';
import express from 'express';
import { backupDatabase, getDb, getLocalDeviceInfo, pruneOldAutoBackups } from './server/db.ts';
import { adminRouter } from './server/routes/admin.ts';
import { erpRouter } from './server/routes/erp.ts';
import { p2pRouter } from './server/routes/p2p.ts';
import { initializeP2PNode } from './server/p2p.ts';
import {
  isCloudSnapshotConfigured,
  pushSnapshotToCloud,
  restoreSnapshotFromCloudIfEmpty,
  scheduleCloudSnapshotPush,
} from './server/cloudSnapshot.ts';

const PORT = Number(process.env.PORT || 3000);
const isProd = process.env.NODE_ENV === 'production';

async function startServer() {
  // Initialize SQLite database & local device identity cleanly at startup
  getDb();
  // On fresh ephemeral containers (e.g. Render redeploy), auto-restore prior data from cloud snapshot if configured
  await restoreSnapshotFromCloudIfEmpty();
  const device = getLocalDeviceInfo();

  const app = express();
  app.disable('x-powered-by');
  app.use(
    express.json({
      limit: '25mb',
      verify: (req, _res, buf) => {
        (req as express.Request).rawBody = buf.toString('utf8');
      },
    })
  );

  // Security headers (compatible with AI Studio preview iframe embedding)
  app.use((req, res, next) => {
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin');
    res.setHeader('Permissions-Policy', 'camera=(), microphone=(), geolocation=()');
    res.setHeader('Cross-Origin-Opener-Policy', 'same-origin-allow-popups');
    res.setHeader('X-DNS-Prefetch-Control', 'off');
    const forwardedProto = String(req.headers['x-forwarded-proto'] || '').split(',')[0].trim();
    if (forwardedProto === 'https' || req.secure) {
      res.setHeader('Strict-Transport-Security', 'max-age=31536000; includeSubDomains');
    }
    next();
  });

  // Auto-save cloud snapshot (debounced) whenever any API mutation succeeds
  app.use('/api', (req, res, next) => {
    if (
      isCloudSnapshotConfigured() &&
      ['POST', 'PUT', 'PATCH', 'DELETE'].includes(req.method) &&
      !req.path.startsWith('/p2p/events-ticket') &&
      !req.path.startsWith('/backups/cloud-snapshot')
    ) {
      res.on('finish', () => {
        if (res.statusCode >= 200 && res.statusCode < 300) {
          scheduleCloudSnapshotPush();
        }
      });
    }
    next();
  });

  // Health endpoint
  app.get('/api/health', (_req, res) => {
    res.json({
      status: 'ok',
      device_id: device.deviceId,
      cloud_persistence: isCloudSnapshotConfigured(),
    });
  });

  // Mount ERP, Admin & Decentralized P2P Mesh APIs
  app.use('/api', adminRouter);
  app.use('/api', erpRouter);
  app.use('/api', p2pRouter);

  // Unknown API routes -> 404 JSON
  app.use('/api', (_req, res) => {
    res.status(404).json({ error: 'API endpoint not found.' });
  });

  if (!isProd) {
    // Provide a WebSocket-free @vite/client shim in Express middlewareMode because
    // Vite 8 still injects the HMR client on port 24678 even when hmr/ws are false.
    app.get('/@vite/client', (_req, res) => {
      res.type('application/javascript').send(`
const sheetsMap = new Map();
export function updateStyle(id, content) {
  let style = sheetsMap.get(id);
  if (!style) {
    style = document.createElement('style');
    style.setAttribute('type', 'text/css');
    style.setAttribute('data-vite-dev-id', id);
    document.head.appendChild(style);
    sheetsMap.set(id, style);
  }
  style.textContent = content;
}
export function removeStyle(id) {
  const style = sheetsMap.get(id);
  if (style) {
    style.remove();
    sheetsMap.delete(id);
  }
}
export function injectQuery(url, queryToInject) {
  if (!url) return url;
  const sep = url.includes('?') ? '&' : '?';
  return url + sep + queryToInject;
}
export function createHotContext() {
  return {
    data: {},
    accept() {},
    acceptExports() {},
    dispose() {},
    prune() {},
    invalidate() {},
    on() {},
    off() {},
    send() {},
  };
}
export class ErrorOverlay extends HTMLElement {}
`);
    });
    const { createServer: createViteServer } = await import('vite');
    const vite = await createViteServer({
      server: { middlewareMode: true, hmr: false, ws: false },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    const distDir = path.resolve(process.env.ERP_DIST_DIR || path.join(process.cwd(), 'dist'));
    if (fs.existsSync(distDir)) {
      app.use(express.static(distDir));
      app.get('*', (_req, res) => {
        res.sendFile(path.join(distDir, 'index.html'));
      });
    } else {
      console.error('[ERP] Missing static dist directory:', distDir);
    }
  }

  // Global error handler
  app.use(
    (
      err: Error & { status?: number },
      _req: express.Request,
      res: express.Response,
      _next: express.NextFunction
    ) => {
      console.error('[ERP Server Error]', err.message);
      res.status(err.status || 500).json({ error: err.message || 'Internal server error.' });
    }
  );

  const server = app.listen(PORT, '0.0.0.0', () => {
    initializeP2PNode(PORT);
    console.log(`EAN Event listening on http://localhost:${PORT} (Device: ${device.deviceId})`);
  });

  // Scheduled automatic local SQLite backup + retention pruning + cloud mirror
  let lastAutoBackupMs = 0;
  try {
    const latestAuto = getDb()
      .prepare(`SELECT created_at FROM backups WHERE backup_type = 'auto' ORDER BY created_at DESC LIMIT 1`)
      .get() as { created_at: string } | undefined;
    if (latestAuto?.created_at) {
      const parsed = Date.parse(latestAuto.created_at);
      if (Number.isFinite(parsed)) lastAutoBackupMs = parsed;
    }
  } catch {
    lastAutoBackupMs = 0;
  }

  const runScheduledBackupCheck = () => {
    try {
      const db = getDb();
      const userCnt = (db.prepare(`SELECT COUNT(*) AS cnt FROM users`).get() as { cnt: number }).cnt;
      if (userCnt === 0) return;

      const settings = db
        .prepare(`SELECT backup_frequency_hours FROM company_settings WHERE id = 1`)
        .get() as { backup_frequency_hours?: number | null } | undefined;
      const rawHours = Number(settings?.backup_frequency_hours || 24);
      const freqHours = Math.min(168, Math.max(1, Number.isFinite(rawHours) ? rawHours : 24));
      const intervalMs = freqHours * 60 * 60 * 1000;

      if (Date.now() - lastAutoBackupMs < intervalMs) return;

      backupDatabase('auto', 'System Scheduler', `Automatic scheduled backup (every ${freqHours}h)`);
      pruneOldAutoBackups(14);
      lastAutoBackupMs = Date.now();
      if (isCloudSnapshotConfigured()) {
        pushSnapshotToCloud().catch(() => {});
      }
    } catch (err) {
      console.warn('[AutoBackup] Scheduled backup check failed:', err instanceof Error ? err.message : err);
    }
  };

  const autoBackupTimer = setInterval(runScheduledBackupCheck, 15 * 60 * 1000);
  autoBackupTimer.unref?.();
  // Run an initial delayed check shortly after startup so overdue backups are caught
  const startupBackupTimer = setTimeout(runScheduledBackupCheck, 60 * 1000);
  startupBackupTimer.unref?.();

  // Flush final cloud snapshot cleanly before Render stops the container during a redeploy
  const shutdown = async () => {
    clearInterval(autoBackupTimer);
    clearTimeout(startupBackupTimer);
    if (isCloudSnapshotConfigured()) {
      await pushSnapshotToCloud().catch(() => {});
    }
    server.close(() => process.exit(0));
    setTimeout(() => process.exit(0), 6000).unref();
  };
  process.once('SIGTERM', () => {
    shutdown().catch(() => process.exit(0));
  });
  process.once('SIGINT', () => {
    shutdown().catch(() => process.exit(0));
  });
}

startServer().catch((err) => {
  console.error('Failed to start EAN Event server:', err);
  process.exit(1);
});
