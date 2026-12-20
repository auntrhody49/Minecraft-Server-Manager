import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  createDefaultBackupSettings,
  createDefaultUiConfig,
  SHARE_ROLE_PERMISSIONS,
  type ServerProfile,
} from '../packages/shared/src/index.js';
import { createDaemonApp } from '../packages/daemon/src/api/createApp.js';
import { BackupManager } from '../packages/daemon/src/backups/backupManager.js';
import { GoogleDriveService } from '../packages/daemon/src/cloud/googleDriveService.js';
import { DataStore } from '../packages/daemon/src/config/store.js';
import { AuditLog } from '../packages/daemon/src/remote/auditLog.js';
import {
  pinnedHttpsRequest,
  RemoteClientManager,
} from '../packages/daemon/src/remote/remoteClientManager.js';
import { RemoteServerManager } from '../packages/daemon/src/remote/remoteServerManager.js';
import { RemoteSecurityGuard } from '../packages/daemon/src/remote/securityGuard.js';
import { decodeInviteCode, SharingManager } from '../packages/daemon/src/remote/sharingManager.js';
import { SchedulerManager } from '../packages/daemon/src/scheduler/schedulerManager.js';
import { ProcessManager } from '../packages/daemon/src/servers/processManager.js';
import { WsHub } from '../packages/daemon/src/ws/hub.js';

describe('Remote Sharing Security: TLS Pinning, One-Time Invites, RBAC & Brute-Force Lockout', () => {
  let hostDataDir: string;
  let srvADir: string;
  let srvBDir: string;
  let store: DataStore;
  let auditLog: AuditLog;
  let securityGuard: RemoteSecurityGuard;
  let sharingManager: SharingManager;
  let wsHub: WsHub;
  let pm: ProcessManager;
  let scheduler: SchedulerManager;
  let remoteServer: RemoteServerManager;
  let remotePort: number;
  let certFingerprint: string;

  beforeAll(async () => {
    hostDataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'msm-sec-host-'));
    srvADir = fs.mkdtempSync(path.join(os.tmpdir(), 'msm-sec-srvA-'));
    srvBDir = fs.mkdtempSync(path.join(os.tmpdir(), 'msm-sec-srvB-'));
    fs.writeFileSync(path.join(srvADir, 'server.properties'), 'server-port=25591\n');
    fs.writeFileSync(path.join(srvBDir, 'server.properties'), 'server-port=25592\n');
    process.env.MSM_DATA_DIR = hostDataDir;
    process.env.MSM_REMOTE_BIND_HOST = '127.0.0.1';

    store = new DataStore();
    store.updateSettings({
      remoteSharing: {
        ...store.getSettings().remoteSharing,
        enabled: true,
        mode: 'direct',
        port: 0,
        publicHost: '127.0.0.1',
        hostLabel: 'TestHost',
        maxFailedAuthAttempts: 4,
        lockoutMinutes: 15,
      },
    });

    const mkSrv = (id: string, name: string, dir: string): ServerProfile => ({
      id,
      name,
      path: dir,
      loader: 'fabric',
      autoStartOnBoot: false,
      autoRestartOnCrash: false,
      launch: {
        mode: 'java-direct',
        javaPath: 'java',
        jvmArgs: [],
        extraProgramArgs: ['nogui'],
        gracefulStopTimeoutSec: 30,
      },
      backupSettings: createDefaultBackupSettings(),
      ui: createDefaultUiConfig('fabric', name),
      createdAt: new Date().toISOString(),
    });

    store.upsertServer(mkSrv('srv-A', 'SharedFabric', srvADir));
    store.upsertServer(mkSrv('srv-B', 'PrivateSecret', srvBDir));

    auditLog = new AuditLog();
    securityGuard = new RemoteSecurityGuard(
      () => store.getSettings().remoteSharing,
      auditLog,
    );
    sharingManager = new SharingManager(store, auditLog);
    const startedAt = new Date().toISOString();
    wsHub = new WsHub(store.daemonToken, startedAt, 'standalone', sharingManager, securityGuard);
    pm = new ProcessManager(store, wsHub);
    const cloud = new GoogleDriveService(store);
    const bm = new BackupManager(store, pm, cloud, wsHub);
    scheduler = new SchedulerManager(store, pm, bm, wsHub);
    const remoteClientManager = new RemoteClientManager(store, wsHub);

    let rsmRef: RemoteServerManager | null = null;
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
      getRemoteServerManager: () => rsmRef,
      startedAt,
      daemonMode: 'standalone',
    });

    remoteServer = new RemoteServerManager(store, app, securityGuard, wsHub, auditLog);
    rsmRef = remoteServer;
    await remoteServer.start();
    const st = await remoteServer.getStatus();
    remotePort = st.port;
    certFingerprint = st.certFingerprintSha256;
  });

  afterAll(async () => {
    delete process.env.MSM_REMOTE_BIND_HOST;
    await remoteServer.stop();
    scheduler.stopAll();
    pm.stopMonitoring();
    wsHub.close();
    for (const d of [hostDataDir, srvADir, srvBDir]) {
      try {
        fs.rmSync(d, { recursive: true, force: true });
      } catch {
        // ignore
      }
    }
  });

  it('aborts TLS handshake when certificate SHA-256 pin does not match (MITM protection)', async () => {
    const wrongPin = '00:'.repeat(31) + '00';
    await expect(
      pinnedHttpsRequest({
        url: `https://127.0.0.1:${remotePort}/api/health`,
        expectedFingerprintSha256: wrongPin,
      }),
    ).rejects.toThrow(/fingerprint mismatch/i);

    const ok = await pinnedHttpsRequest({
      url: `https://127.0.0.1:${remotePort}/api/health`,
      expectedFingerprintSha256: certFingerprint,
    });
    expect(ok.status).toBe(200);
    const body = JSON.parse(ok.body.toString('utf8')) as { ok: boolean; dataDir?: string };
    expect(body.ok).toBe(true);
    expect(body.dataDir).toBeUndefined(); // Never leak host paths over external port
  });

  it('rejects local owner daemon.token on the external remote TLS port', async () => {
    const res = await pinnedHttpsRequest({
      url: `https://127.0.0.1:${remotePort}/api/servers`,
      headers: { 'x-msm-token': store.daemonToken },
      expectedFingerprintSha256: certFingerprint,
    });
    expect(res.status).toBe(401);
    securityGuard.clearAllBans();
  });

  it('enforces one-time invite redemption, strict per-server RBAC, path sanitization, and instant revocation', async () => {
    const { inviteCode } = sharingManager.createInvite({
      label: 'FriendAlex',
      grants: [
        {
          serverId: 'srv-A',
          role: 'operator',
          permissions: SHARE_ROLE_PERMISSIONS.operator,
        },
      ],
      expiresInHours: 24,
      endpoint: `https://127.0.0.1:${remotePort}`,
      mode: 'direct',
      certFingerprintSha256: certFingerprint,
    });

    const decoded = decodeInviteCode(inviteCode);
    expect(decoded.fingerprint).toBe(certFingerprint);

    // 1. First redemption succeeds
    const redeemRes = await pinnedHttpsRequest({
      url: `${decoded.endpoint}/api/remote/redeem`,
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ secret: decoded.secret, deviceLabel: 'Alex PC' }),
      expectedFingerprintSha256: certFingerprint,
    });
    expect(redeemRes.status).toBe(200);
    const { peerId, peerToken } = JSON.parse(redeemRes.body.toString('utf8')) as {
      peerId: string;
      peerToken: string;
    };
    expect(peerToken.length).toBe(64);

    // 2. Replaying the exact same invite fails immediately
    const replayRes = await pinnedHttpsRequest({
      url: `${decoded.endpoint}/api/remote/redeem`,
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ secret: decoded.secret }),
      expectedFingerprintSha256: certFingerprint,
    });
    expect(replayRes.status).toBe(403);
    securityGuard.clearAllBans();

    // 3. Peer sees ONLY srv-A (never srv-B) with sanitized host filesystem path
    const listRes = await pinnedHttpsRequest({
      url: `${decoded.endpoint}/api/servers`,
      headers: { 'x-msm-peer-token': peerToken },
      expectedFingerprintSha256: certFingerprint,
    });
    expect(listRes.status).toBe(200);
    const listData = JSON.parse(listRes.body.toString('utf8')) as { profiles: ServerProfile[] };
    expect(listData.profiles).toHaveLength(1);
    expect(listData.profiles[0]!.id).toBe('srv-A');
    expect(listData.profiles[0]!.path).toBe('[Shared Remote Server]');

    // 4. Operator CAN read srv-A console, CANNOT read srv-A files, CANNOT touch srv-B, CANNOT read host settings
    const okConsole = await pinnedHttpsRequest({
      url: `${decoded.endpoint}/api/servers/srv-A/console`,
      headers: { 'x-msm-peer-token': peerToken },
      expectedFingerprintSha256: certFingerprint,
    });
    expect(okConsole.status).toBe(200);

    const deniedFiles = await pinnedHttpsRequest({
      url: `${decoded.endpoint}/api/servers/srv-A/files`,
      headers: { 'x-msm-peer-token': peerToken },
      expectedFingerprintSha256: certFingerprint,
    });
    expect(deniedFiles.status).toBe(403);

    const deniedOtherServer = await pinnedHttpsRequest({
      url: `${decoded.endpoint}/api/servers/srv-B/console`,
      headers: { 'x-msm-peer-token': peerToken },
      expectedFingerprintSha256: certFingerprint,
    });
    expect(deniedOtherServer.status).toBe(403);

    const deniedSettings = await pinnedHttpsRequest({
      url: `${decoded.endpoint}/api/settings`,
      headers: { 'x-msm-peer-token': peerToken },
      expectedFingerprintSha256: certFingerprint,
    });
    expect(deniedSettings.status).toBe(403);

    // 5. Instant revocation immediately invalidates peerToken
    sharingManager.revokePeer(peerId);
    const afterRevoke = await pinnedHttpsRequest({
      url: `${decoded.endpoint}/api/servers`,
      headers: { 'x-msm-peer-token': peerToken },
      expectedFingerprintSha256: certFingerprint,
    });
    expect(afterRevoke.status).toBe(401);
  });

  it('auto-bans attacking IP after exceeding maxFailedAuthAttempts and logs it in audit log', async () => {
    securityGuard.clearAllBans();

    for (let i = 0; i < 4; i++) {
      const r = await pinnedHttpsRequest({
        url: `https://127.0.0.1:${remotePort}/api/servers`,
        headers: { 'x-msm-peer-token': 'deadbeef'.repeat(8) },
        expectedFingerprintSha256: certFingerprint,
      });
      expect(r.status).toBe(401);
    }

    // 5th request must be immediately blocked with 429 IP lockout
    const locked = await pinnedHttpsRequest({
      url: `https://127.0.0.1:${remotePort}/api/health`,
      expectedFingerprintSha256: certFingerprint,
    });
    expect(locked.status).toBe(429);
    expect(securityGuard.getBannedIps().length).toBeGreaterThanOrEqual(1);
    expect(auditLog.getRecent(20).some((e) => e.action === 'security.ip_banned')).toBe(true);
  });

  it('prevents remote Admin peers from mutating host launch binaries/scripts (RCE defense), cross-server IDOR, newline command injection, and remote asset corruption', async () => {
    securityGuard.clearAllBans();

    // Seed a private backup and schedule on srv-B (which the peer does NOT have access to)
    store.upsertBackup({
      id: 'bkp-secret-B',
      serverId: 'srv-B',
      serverName: 'PrivateSecret',
      profile: 'worlds-configs',
      fileName: 'private.zip',
      localPath: path.join(hostDataDir, 'private.zip'),
      sizeBytes: 123,
      fileCount: 1,
      sha256: 'a'.repeat(64),
      md5: 'b'.repeat(32),
      verified: true,
      createdAt: new Date().toISOString(),
      trigger: 'manual',
      cloudSync: { status: 'none' },
    });
    store.upsertSchedule({
      id: 'sch-secret-B',
      serverId: 'srv-B',
      name: 'Secret Schedule',
      enabled: true,
      cron: '0 4 * * *',
      action: 'restart',
      payload: {},
    });

    // Grant full 'admin' share preset on srv-A ONLY
    const { inviteCode } = sharingManager.createInvite({
      label: 'AdminPeer',
      grants: [
        {
          serverId: 'srv-A',
          role: 'admin',
          permissions: SHARE_ROLE_PERMISSIONS.admin,
        },
      ],
      expiresInHours: 24,
      endpoint: `https://127.0.0.1:${remotePort}`,
      mode: 'direct',
      certFingerprintSha256: certFingerprint,
    });
    const decoded = decodeInviteCode(inviteCode);
    const redeemRes = await pinnedHttpsRequest({
      url: `${decoded.endpoint}/api/remote/redeem`,
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ secret: decoded.secret }),
      expectedFingerprintSha256: certFingerprint,
    });
    const { peerToken } = JSON.parse(redeemRes.body.toString('utf8')) as { peerToken: string };

    // 1. Remote Admin tries to hijack javaPath, launch mode, scriptPath, jvmArgs, and autoStartOnBoot
    const rceAttempt = await pinnedHttpsRequest({
      url: `${decoded.endpoint}/api/servers/srv-A`,
      method: 'PUT',
      headers: {
        'x-msm-peer-token': peerToken,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        autoStartOnBoot: true,
        path: 'C:\\Windows\\System32',
        launch: {
          mode: 'script',
          javaPath: 'C:\\Windows\\System32\\cmd.exe',
          scriptPath: 'C:\\evil.ps1',
          serverJar: 'evil.jar',
          jvmArgs: ['-XX:OnOutOfMemoryError=calc.exe'],
          maxRamMb: 6144,
        },
        ui: {
          bannerImage: 'remote__rconn-12345__srv-A-banner-999.png',
        },
      }),
      expectedFingerprintSha256: certFingerprint,
    });
    expect(rceAttempt.status).toBe(200);
    const hostStored = store.getServer('srv-A')!;
    expect(hostStored.path).toBe(srvADir);
    expect(hostStored.autoStartOnBoot).toBe(false);
    expect(hostStored.launch.mode).toBe('java-direct');
    expect(hostStored.launch.javaPath).toBe('java');
    expect(hostStored.launch.scriptPath).toBeUndefined();
    expect(hostStored.launch.jvmArgs).toEqual([]);
    // Safe RAM adjustment WAS allowed:
    expect(hostStored.launch.maxRamMb).toBe(6144);
    // Remote proxy prefix was stripped before saving to host store:
    expect(hostStored.ui.bannerImage).toBe('srv-A-banner-999.png');

    // Response returned to remote peer must keep host paths sanitized:
    const putResp = JSON.parse(rceAttempt.body.toString('utf8')) as { profile: ServerProfile };
    expect(putResp.profile.path).toBe('[Shared Remote Server]');
    expect(putResp.profile.launch.javaPath).toBe('[Host Managed]');

    // 2. Cross-server IDOR attempts against srv-B's backup and schedule via srv-A's URL must fail with 404
    const idorBkpDel = await pinnedHttpsRequest({
      url: `${decoded.endpoint}/api/servers/srv-A/backups/bkp-secret-B`,
      method: 'DELETE',
      headers: { 'x-msm-peer-token': peerToken },
      expectedFingerprintSha256: certFingerprint,
    });
    expect(idorBkpDel.status).toBe(404);
    expect(store.getBackup('bkp-secret-B')).toBeDefined();

    const idorSchDel = await pinnedHttpsRequest({
      url: `${decoded.endpoint}/api/servers/srv-A/schedules/sch-secret-B`,
      method: 'DELETE',
      headers: { 'x-msm-peer-token': peerToken },
      expectedFingerprintSha256: certFingerprint,
    });
    expect(idorSchDel.status).toBe(404);
    expect(store.getSchedule('sch-secret-B')).toBeDefined();

    // 3. Newline / command-injection username in player action must be rejected
    const badPlayer = await pinnedHttpsRequest({
      url: `${decoded.endpoint}/api/servers/srv-A/players/action`,
      method: 'POST',
      headers: {
        'x-msm-peer-token': peerToken,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        action: 'whitelist-add',
        target: 'Steve\nop Attacker',
      }),
      expectedFingerprintSha256: certFingerprint,
    });
    expect(badPlayer.status).toBe(400);

    // 4. Unauthenticated external access to /api/assets must be rejected (401)
    const unauthAsset = await pinnedHttpsRequest({
      url: `${decoded.endpoint}/api/assets/srv-A-banner-999.png`,
      expectedFingerprintSha256: certFingerprint,
    });
    expect(unauthAsset.status).toBe(401);
    securityGuard.clearAllBans();
  });
});
