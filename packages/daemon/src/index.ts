import http from 'node:http';
import { createDaemonApp } from './api/createApp.js';
import { BackupManager } from './backups/backupManager.js';
import { GoogleDriveService } from './cloud/googleDriveService.js';
import { getDataDir } from './config/paths.js';
import { DataStore } from './config/store.js';
import { AuditLog } from './remote/auditLog.js';
import { RemoteClientManager } from './remote/remoteClientManager.js';
import { RemoteServerManager } from './remote/remoteServerManager.js';
import { RemoteSecurityGuard } from './remote/securityGuard.js';
import { SharingManager } from './remote/sharingManager.js';
import { SchedulerManager } from './scheduler/schedulerManager.js';
import { ProcessManager } from './servers/processManager.js';
import { WsHub } from './ws/hub.js';

const isServiceMode = process.argv.includes('--service');
const startedAt = new Date().toISOString();

async function main(): Promise<void> {
  const store = new DataStore();
  const settings = store.getSettings();
  const port = Number(process.env.MSM_DAEMON_PORT) || settings.daemonPort;
  const host = process.env.MSM_DAEMON_HOST || settings.bindHost || '127.0.0.1';

  const auditLog = new AuditLog();
  const securityGuard = new RemoteSecurityGuard(
    () => store.getSettings().remoteSharing,
    auditLog,
  );
  const sharingManager = new SharingManager(store, auditLog);

  const wsHub = new WsHub(
    store.daemonToken,
    startedAt,
    isServiceMode ? 'service' : 'standalone',
    sharingManager,
    securityGuard,
    () => store.getSettings().remoteSharing.mode === 'cloudflare-tunnel',
  );

  const processManager = new ProcessManager(store, wsHub);
  const cloudService = new GoogleDriveService(store);
  const backupManager = new BackupManager(store, processManager, cloudService, wsHub);
  const schedulerManager = new SchedulerManager(store, processManager, backupManager, wsHub);
  const remoteClientManager = new RemoteClientManager(store, wsHub);

  let remoteServerManager: RemoteServerManager | null = null;
  let shuttingDown = false;
  let shutdownFn: ((signal: string) => Promise<void>) | null = null;

  const app = createDaemonApp({
    store,
    processManager,
    backupManager,
    cloudService,
    schedulerManager,
    wsHub,
    auditLog,
    securityGuard,
    sharingManager,
    remoteClientManager,
    getRemoteServerManager: () => remoteServerManager,
    onRequestShutdown: () => {
      if (shutdownFn) void shutdownFn('API_SHUTDOWN');
    },
    startedAt,
    daemonMode: isServiceMode ? 'service' : 'standalone',
  });

  remoteServerManager = new RemoteServerManager(
    store,
    app,
    securityGuard,
    wsHub,
    auditLog,
  );

  const server = http.createServer(app);
  wsHub.attach(server);

  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(port, host, () => {
      server.off('error', reject);
      resolve();
    });
  });

  processManager.startMonitoring();
  schedulerManager.startAll();
  remoteClientManager.startAll();

  // Start external TLS Remote Sharing listener if enabled by host
  if (settings.remoteSharing.enabled) {
    try {
      await remoteServerManager.start();
    } catch (err) {
      console.error('[MSM Daemon] Failed to start Remote Sharing TLS listener:', err);
    }
  }

  console.log(
    `[MSM Daemon] Listening on http://${host}:${port} (mode=${isServiceMode ? 'service' : 'standalone'}, dataDir=${getDataDir()})`,
  );

  // Auto-start servers configured for boot (critical for Wake-on-LAN pre-login startup)
  if (isServiceMode || process.env.MSM_RUN_BOOT_AUTOSTART === '1') {
    void schedulerManager.runBootAutoStarts();
  }

  const shutdown = async (signal: string) => {
    if (shuttingDown) return;
    shuttingDown = true;
    console.log(`[MSM Daemon] Received ${signal}. Gracefully stopping running Minecraft servers...`);
    schedulerManager.stopAll();
    processManager.stopMonitoring();
    remoteClientManager.stopAll();
    if (remoteServerManager) {
      await remoteServerManager.stop().catch(() => {});
    }
    try {
      await processManager.stopAllServersGracefully();
    } catch (err) {
      console.error('[MSM Daemon] Error during server shutdown:', err);
    }
    wsHub.close();
    server.close(() => {
      process.exit(0);
    });
    setTimeout(() => process.exit(0), 65000).unref();
  };

  shutdownFn = shutdown;
  process.on('SIGINT', () => void shutdown('SIGINT'));
  process.on('SIGTERM', () => void shutdown('SIGTERM'));
  process.on('SIGHUP', () => void shutdown('SIGHUP'));
}

main().catch((err) => {
  console.error('[MSM Daemon] Fatal startup error:', err);
  process.exit(1);
});
