import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createDaemonApp } from '../packages/daemon/src/api/createApp.js';
import { BackupManager } from '../packages/daemon/src/backups/backupManager.js';
import { GoogleDriveService } from '../packages/daemon/src/cloud/googleDriveService.js';
import { DataStore } from '../packages/daemon/src/config/store.js';
import { AuditLog } from '../packages/daemon/src/remote/auditLog.js';
import { RemoteClientManager } from '../packages/daemon/src/remote/remoteClientManager.js';
import { RemoteSecurityGuard } from '../packages/daemon/src/remote/securityGuard.js';
import { SharingManager } from '../packages/daemon/src/remote/sharingManager.js';
import { SchedulerManager } from '../packages/daemon/src/scheduler/schedulerManager.js';
import { ProcessManager } from '../packages/daemon/src/servers/processManager.js';
import { WsHub } from '../packages/daemon/src/ws/hub.js';

describe('Daemon REST API & WebSocket integration', () => {
  let tmpDataDir: string;
  let tmpServerDir: string;
  let tmpBackupRoot: string;
  let httpServer: http.Server;
  let wsHub: WsHub;
  let scheduler: SchedulerManager;
  let pm: ProcessManager;
  let baseUrl: string;
  let wsUrl: string;
  let token: string;

  beforeAll(async () => {
    tmpDataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'msm-api-data-'));
    tmpServerDir = fs.mkdtempSync(path.join(os.tmpdir(), 'msm-api-srv-'));
    tmpBackupRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'msm-api-bkp-'));
    process.env.MSM_DATA_DIR = tmpDataDir;

    // Seed a realistic synthetic Fabric server directory
    fs.mkdirSync(path.join(tmpServerDir, 'world'), { recursive: true });
    fs.mkdirSync(path.join(tmpServerDir, 'config'), { recursive: true });
    fs.mkdirSync(path.join(tmpServerDir, 'mods'), { recursive: true });
    fs.writeFileSync(path.join(tmpServerDir, 'fabric-server-launch.jar'), '');
    fs.writeFileSync(path.join(tmpServerDir, 'start.bat'), 'java -Xmx4G -jar fabric-server-launch.jar nogui\npause');
    fs.writeFileSync(path.join(tmpServerDir, 'server.properties'), 'server-port=25599\nmax-players=12\ndifficulty=normal\nlevel-name=world\n');
    fs.writeFileSync(path.join(tmpServerDir, 'world', 'level.dat'), 'WORLD_OK');
    fs.writeFileSync(path.join(tmpServerDir, 'config', 'sample.toml'), 'enabled = true\n');

    const store = new DataStore();
    store.updateSettings({ backupRootDir: tmpBackupRoot });
    token = store.daemonToken;

    const startedAt = new Date().toISOString();
    const auditLog = new AuditLog();
    const securityGuard = new RemoteSecurityGuard(
      () => store.getSettings().remoteSharing,
      auditLog,
    );
    const sharingManager = new SharingManager(store, auditLog);
    wsHub = new WsHub(token, startedAt, 'standalone', sharingManager, securityGuard);
    pm = new ProcessManager(store, wsHub);
    const cloud = new GoogleDriveService(store);
    const bm = new BackupManager(store, pm, cloud, wsHub);
    scheduler = new SchedulerManager(store, pm, bm, wsHub);
    const remoteClientManager = new RemoteClientManager(store, wsHub);

    const app = createDaemonApp({
      store,
      processManager: pm,
      backupManager: bm,
      cloudService: cloud,
      schedulerManager: scheduler,
      wsHub,
      auditLog,
      securityGuard,
      sharingManager,
      remoteClientManager,
      getRemoteServerManager: () => null,
      startedAt,
      daemonMode: 'standalone',
    });

    httpServer = http.createServer(app);
    wsHub.attach(httpServer);

    await new Promise<void>((resolve) => {
      httpServer.listen(0, '127.0.0.1', () => resolve());
    });
    const addr = httpServer.address();
    const port = typeof addr === 'object' && addr ? addr.port : 0;
    baseUrl = `http://127.0.0.1:${port}`;
    wsUrl = `ws://127.0.0.1:${port}/ws`;
  });

  afterAll(async () => {
    scheduler.stopAll();
    pm.stopMonitoring();
    wsHub.close();
    await new Promise<void>((resolve) => httpServer.close(() => resolve()));
    for (const d of [tmpDataDir, tmpServerDir, tmpBackupRoot]) {
      try {
        fs.rmSync(d, { recursive: true, force: true });
      } catch {
        // ignore
      }
    }
  });

  it('exposes minimal /api/health, blocks untrusted web CORS origins, and escapes OAuth callback HTML', async () => {
    const health = await fetch(`${baseUrl}/api/health`);
    expect(health.status).toBe(200);
    const healthBody = (await health.json()) as { ok: boolean; dataDir?: string; pid?: number };
    expect(healthBody.ok).toBe(true);
    expect(healthBody.dataDir).toBeUndefined();
    expect(healthBody.pid).toBeUndefined();

    // External websites must NOT receive Access-Control-Allow-Origin
    const evilCors = await fetch(`${baseUrl}/api/health`, {
      headers: { Origin: 'https://evil-attacker.example' },
    });
    expect(evilCors.headers.get('access-control-allow-origin')).toBeNull();

    // Localhost Vite dev origin IS allowed
    const localCors = await fetch(`${baseUrl}/api/health`, {
      headers: { Origin: 'http://127.0.0.1:5173' },
    });
    expect(localCors.headers.get('access-control-allow-origin')).toBe('http://127.0.0.1:5173');

    // Reflected XSS payload on OAuth callback must be HTML-escaped with strict CSP
    const oauthRes = await fetch(
      `${baseUrl}/api/cloud/gdrive/callback?error=${encodeURIComponent('<script>alert(1)</script>')}`,
    );
    expect(oauthRes.status).toBe(400);
    expect(oauthRes.headers.get('content-security-policy')).toContain("default-src 'none'");
    const oauthHtml = await oauthRes.text();
    expect(oauthHtml).not.toContain('<script>alert(1)</script>');
    expect(oauthHtml).toContain('&lt;script&gt;alert(1)&lt;/script&gt;');

    const unauth = await fetch(`${baseUrl}/api/servers`);
    expect(unauth.status).toBe(401);

    const authed = await fetch(`${baseUrl}/api/servers`, {
      headers: { 'x-msm-token': token },
    });
    expect(authed.status).toBe(200);
  });

  it('connects over WebSocket with valid token and receives hello handshake', async () => {
    const hello = await new Promise<{ type: string; mode: string }>((resolve, reject) => {
      const ws = new WebSocket(`${wsUrl}?token=${encodeURIComponent(token)}`);
      ws.addEventListener(
        'message',
        (ev) => {
          ws.close();
          resolve(JSON.parse(String(ev.data)) as { type: string; mode: string });
        },
        { once: true },
      );
      ws.addEventListener('error', (err) => reject(err), { once: true });
    });
    expect(hello.type).toBe('hello');
    expect(hello.mode).toBe('standalone');
  });

  it('imports a server, edits properties, customizes UI, creates backup, and schedules a task end-to-end', async () => {
    const headers = { 'x-msm-token': token, 'Content-Type': 'application/json' };

    // 1. Import server
    const createRes = await fetch(`${baseUrl}/api/servers`, {
      method: 'POST',
      headers,
      body: JSON.stringify({ path: tmpServerDir, name: 'ApiFabric' }),
    });
    expect(createRes.status).toBe(201);
    const { profile } = (await createRes.json()) as { profile: { id: string; loader: string } };
    expect(profile.loader).toBe('fabric');

    // 2. Customize UI accent color
    const uiRes = await fetch(`${baseUrl}/api/servers/${profile.id}/ui`, {
      method: 'PUT',
      headers,
      body: JSON.stringify({ accentColor: '#ef4444' }),
    });
    expect(uiRes.status).toBe(200);
    const uiData = (await uiRes.json()) as { accentColor: string };
    expect(uiData.accentColor).toBe('#ef4444');

    // 3. Edit server.properties
    const propRes = await fetch(`${baseUrl}/api/servers/${profile.id}/properties`, {
      method: 'PUT',
      headers,
      body: JSON.stringify({ entries: { difficulty: 'hard' } }),
    });
    expect(propRes.status).toBe(200);
    const propBody = (await propRes.json()) as { entries: Record<string, string> };
    expect(propBody.entries.difficulty).toBe('hard');
    expect(propBody.entries['server-port']).toBe('25599');

    // 4. List configs & browse files
    const cfgRes = await fetch(`${baseUrl}/api/servers/${profile.id}/configs`, { headers });
    expect(cfgRes.status).toBe(200);
    const cfgBody = (await cfgRes.json()) as { files: Array<{ relativePath: string }> };
    expect(cfgBody.files.some((f) => f.relativePath === 'config/sample.toml')).toBe(true);

    // 5. Create verified backup
    const bkpRes = await fetch(`${baseUrl}/api/servers/${profile.id}/backups`, {
      method: 'POST',
      headers,
      body: JSON.stringify({ profile: 'worlds-configs', note: 'API smoke test' }),
    });
    expect(bkpRes.status).toBe(201);
    const bkpBody = (await bkpRes.json()) as { verified: boolean; profile: string };
    expect(bkpBody.verified).toBe(true);
    expect(bkpBody.profile).toBe('worlds-configs');

    // 6. Create scheduled task
    const schRes = await fetch(`${baseUrl}/api/servers/${profile.id}/schedules`, {
      method: 'POST',
      headers,
      body: JSON.stringify({
        name: 'Nightly Backup',
        cron: '0 4 * * *',
        action: 'backup',
        payload: { backupProfile: 'worlds-configs' },
      }),
    });
    expect(schRes.status).toBe(201);
    const schBody = (await schRes.json()) as { nextRunAt?: string };
    expect(schBody.nextRunAt).toBeTruthy();

    // 7. Reorder servers & persist custom appearance settings
    const reorderRes = await fetch(`${baseUrl}/api/servers/reorder`, {
      method: 'PUT',
      headers,
      body: JSON.stringify({ serverIds: [profile.id] }),
    });
    expect(reorderRes.status).toBe(200);
    const reorderBody = (await reorderRes.json()) as { profiles: Array<{ id: string }> };
    expect(reorderBody.profiles[0]?.id).toBe(profile.id);

    const setRes = await fetch(`${baseUrl}/api/settings`, {
      method: 'PUT',
      headers,
      body: JSON.stringify({
        appearance: {
          themePreset: 'crimson-dusk',
          sidebarMode: 'expanded',
          animations: { checkmarkDraw: true, dragLift: true },
        },
      }),
    });
    expect(setRes.status).toBe(200);
    const setBody = (await setRes.json()) as {
      appearance: { themePreset: string; sidebarMode: string; toasts: { position: string } };
    };
    expect(setBody.appearance.themePreset).toBe('crimson-dusk');
    expect(setBody.appearance.sidebarMode).toBe('expanded');
    expect(setBody.appearance.toasts.position).toBe('bottom-right');
  });
});
