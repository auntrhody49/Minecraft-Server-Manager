import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import cors from 'cors';
import express, { type NextFunction, type Request, type Response } from 'express';
import multer from 'multer';
import {
  createDefaultBackupSettings,
  createDefaultUiConfig,
  type BackupProfile,
  type PeerServerGrant,
  type ScheduleTask,
  type ServerProfile,
  type ServerUiConfig,
} from '@msm/shared';
import {
  CompositeAuthProvider,
  createAuthMiddleware,
  requireLocalOwnerOnly,
  requirePermission,
  type AuthedRequest,
} from '../auth/middleware.js';
import { sanitizeSlug, type BackupManager } from '../backups/backupManager.js';
import type { GoogleDriveService } from '../cloud/googleDriveService.js';
import { getAssetsDir, getDataDir } from '../config/paths.js';
import type { DataStore } from '../config/store.js';
import {
  getServerProperties,
  listServerConfigFiles,
  readStructuredConfigFile,
  saveStructuredConfigFile,
  updateServerProperties,
} from '../configs/configManager.js';
import {
  createServerDirectory,
  deleteServerPath,
  listServerDirectory,
  readServerTextFile,
  renameServerPath,
  writeServerTextFile,
} from '../files/fileManager.js';
import {
  deleteModOrPlugin,
  getModsOrPluginsDir,
  listModsOrPlugins,
  toggleModOrPlugin,
} from '../mods/modsManager.js';
import {
  addOpOffline,
  addWhitelistOffline,
  banPlayerOffline,
  pardonIpOffline,
  pardonPlayerOffline,
  readPlayerLists,
  removeOpOffline,
  removeWhitelistOffline,
} from '../players/playersManager.js';
import type { AuditLog } from '../remote/auditLog.js';
import {
  parseVirtualRemoteServerId,
  type RemoteClientManager,
} from '../remote/remoteClientManager.js';
import type { RemoteServerManager } from '../remote/remoteServerManager.js';
import { extractClientIp, type RemoteSecurityGuard } from '../remote/securityGuard.js';
import type { SharingManager } from '../remote/sharingManager.js';
import type { SchedulerManager } from '../scheduler/schedulerManager.js';
import type { ProcessManager } from '../servers/processManager.js';
import { detectServerDirectory, scanDirectoryForServers } from '../servers/serverDetector.js';
import {
  getBootServiceStatus,
  installBootService,
  uninstallBootService,
} from '../system/bootServiceManager.js';
import {
  detectGoogleDriveDesktopFolders,
  detectJavaInstallations,
  detectNotepadPlusPlus,
} from '../system/systemDetector.js';
import type { WsHub } from '../ws/hub.js';

export interface DaemonServices {
  store: DataStore;
  processManager: ProcessManager;
  backupManager: BackupManager;
  cloudService: GoogleDriveService;
  schedulerManager: SchedulerManager;
  wsHub: WsHub;
  auditLog: AuditLog;
  securityGuard: RemoteSecurityGuard;
  sharingManager: SharingManager;
  remoteClientManager: RemoteClientManager;
  getRemoteServerManager: () => RemoteServerManager | null;
  onRequestShutdown?: () => void;
  startedAt: string;
  daemonMode: 'service' | 'standalone';
}

function escapeHtml(input: string): string {
  return input
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function isAllowedCorsOrigin(origin: string | undefined): boolean {
  if (!origin || origin === 'null' || origin.startsWith('file://')) return true;
  try {
    const parsed = new URL(origin);
    return (
      (parsed.protocol === 'http:' || parsed.protocol === 'https:') &&
      (parsed.hostname === '127.0.0.1' ||
        parsed.hostname === 'localhost' ||
        parsed.hostname === '[::1]')
    );
  } catch {
    return false;
  }
}

function hasValidRasterImageSignature(buf: Buffer, ext: string): boolean {
  if (buf.length < 12) return false;
  if (ext === '.png') {
    return (
      buf[0] === 0x89 &&
      buf[1] === 0x50 &&
      buf[2] === 0x4e &&
      buf[3] === 0x47
    );
  }
  if (ext === '.jpg' || ext === '.jpeg') {
    return buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff;
  }
  if (ext === '.gif') {
    const hdr = buf.subarray(0, 6).toString('ascii');
    return hdr === 'GIF87a' || hdr === 'GIF89a';
  }
  if (ext === '.webp') {
    return (
      buf.subarray(0, 4).toString('ascii') === 'RIFF' &&
      buf.subarray(8, 12).toString('ascii') === 'WEBP'
    );
  }
  return false;
}

function stripRemoteAssetPrefix(assetName?: string): string | undefined {
  if (!assetName) return assetName;
  const match = /^remote__[^_]+__(.+)$/.exec(assetName);
  return match?.[1] ?? assetName;
}

function sanitizeUiAssetNames<T extends Partial<ServerUiConfig>>(ui: T): T {
  const next = { ...ui };
  if (typeof next.iconImage === 'string') {
    next.iconImage = stripRemoteAssetPrefix(next.iconImage);
  }
  if (typeof next.bannerImage === 'string') {
    next.bannerImage = stripRemoteAssetPrefix(next.bannerImage);
  }
  return next;
}

function sanitizeServerProfileForPeer(
  s: ServerProfile,
  grant?: PeerServerGrant,
): ServerProfile & { grantedPermissions?: PeerServerGrant['permissions']; grantedRole?: PeerServerGrant['role'] } {
  return {
    ...s,
    path: '[Shared Remote Server]',
    launch: {
      ...s.launch,
      javaPath: '[Host Managed]',
      scriptPath: s.launch.scriptPath ? path.basename(s.launch.scriptPath) : undefined,
    },
    backupSettings: {
      ...s.backupSettings,
      customDir: undefined,
    },
    ...(grant
      ? {
          grantedPermissions: grant.permissions,
          grantedRole: grant.role,
        }
      : {}),
  };
}

function getParam(req: Request, key: string): string {
  const val = req.params[key];
  return Array.isArray(val) ? val[0] ?? '' : val ?? '';
}

function getQueryString(req: Request, key: string): string | undefined {
  const val = req.query[key];
  if (typeof val === 'string') return val;
  return undefined;
}

function sendError(res: Response, err: unknown, status = 400): void {
  const message = err instanceof Error ? err.message : String(err);
  res.status(status).json({ error: message });
}

export function createDaemonApp(services: DaemonServices): express.Express {
  const {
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
    getRemoteServerManager,
    onRequestShutdown,
    startedAt,
    daemonMode,
  } = services;

  const app = express();
  app.disable('x-powered-by');
  app.use(
    cors({
      origin: (origin, callback) => {
        if (isAllowedCorsOrigin(origin)) {
          callback(null, true);
        } else {
          callback(null, false);
        }
      },
    }),
  );

  // Capture raw body for transparent remote proxying when needed
  app.use(
    express.json({
      limit: '15mb',
      verify: (req, _res, buf) => {
        (req as Request & { rawBody?: Buffer }).rawBody = buf;
      },
    }),
  );

  const authProvider = new CompositeAuthProvider(
    store.daemonToken,
    sharingManager,
    securityGuard,
    () => store.getSettings().remoteSharing.mode === 'cloudflare-tunnel',
  );
  const authMiddleware = createAuthMiddleware(authProvider);
  const can = (perm: Parameters<typeof requirePermission>[1]) =>
    requirePermission(authProvider, perm);
  const localOnly = requireLocalOwnerOnly();

  const auditPeerAction = (req: AuthedRequest, action: string, detail?: string, serverId?: string) => {
    if (!req.auth?.isRemote) return;
    auditLog.record({
      ip: req.auth.remoteIp || 'unknown',
      actorType: 'peer',
      actorId: req.auth.userId,
      actorLabel: req.auth.displayName,
      action,
      serverId,
      detail,
      outcome: 'ok',
    });
  };

  const uploadMemory = multer({
    storage: multer.memoryStorage(),
    limits: { fileSize: 200 * 1024 * 1024 },
  });

  // --- Public Endpoints ---
  app.get('/api/health', (req: AuthedRequest, res) => {
    // Keep unauthenticated health minimal on all listeners so local filesystem paths or PIDs never leak
    res.json({
      ok: true,
      name: req.isRemoteListener ? 'Minecraft Server Manager' : 'Minecraft Server Manager Daemon',
      version: '0.1.0',
    });
  });

  // One-time Invite Redemption (available over hardened remote HTTPS port)
  app.post('/api/remote/redeem', (req: AuthedRequest, res) => {
    const isCf = store.getSettings().remoteSharing.mode === 'cloudflare-tunnel';
    const ip = extractClientIp(req, Boolean(req.isRemoteListener) && isCf);

    if (securityGuard.isIpBanned(ip)) {
      res.status(429).json({ error: 'Too many failed attempts. Your IP is temporarily locked out.' });
      return;
    }

    try {
      const { secret, deviceLabel } = req.body as { secret?: string; deviceLabel?: string };
      if (!secret || typeof secret !== 'string' || secret.trim().length < 16) {
        securityGuard.recordAuthFailure(ip, 'Malformed invite redemption attempt');
        res.status(400).json({ error: 'Invalid invite secret.' });
        return;
      }

      const redeemed = sharingManager.redeemInvite(secret, deviceLabel, ip);
      securityGuard.recordAuthSuccess(ip);
      res.status(200).json(redeemed);
    } catch (err) {
      securityGuard.recordAuthFailure(ip, (err as Error).message);
      sendError(res, err, 403);
    }
  });

  // Google Drive OAuth2 Loopback Callback (strictly local-only)
  app.get('/api/cloud/gdrive/callback', async (req: AuthedRequest, res) => {
    if (req.isRemoteListener) {
      res.status(403).send('Forbidden');
      return;
    }

    const code = getQueryString(req, 'code');
    const state = getQueryString(req, 'state');
    const oauthErr = getQueryString(req, 'error');

    res.setHeader('Content-Security-Policy', "default-src 'none'; style-src 'unsafe-inline'");
    res.setHeader('X-Content-Type-Options', 'nosniff');

    if (oauthErr) {
      res.status(400).send(`
        <html><body style="font-family:Segoe UI,sans-serif;background:#0f172a;color:#f8fafc;padding:40px;">
          <h2>Google Drive Authorization Cancelled</h2>
          <p>Error: ${escapeHtml(oauthErr)}</p>
          <p>You can close this tab and return to Minecraft Server Manager.</p>
        </body></html>`);
      return;
    }

    if (!code || !state) {
      res.status(400).send('Missing code or state parameter.');
      return;
    }

    try {
      const result = await cloudService.handleOAuthCallback(code, state);
      wsHub.broadcast({
        type: 'toast',
        level: 'success',
        title: 'Google Drive Connected',
        message: result.email ? `Signed in as ${result.email}` : 'Ready for cloud backups.',
      });
      res.send(`
        <html><body style="font-family:Segoe UI,sans-serif;background:#0b1120;color:#f8fafc;padding:48px;text-align:center;">
          <div style="max-width:480px;margin:0 auto;background:#111827;border:1px solid #10b981;border-radius:16px;padding:32px;">
            <h2 style="color:#10b981;margin-top:0;">Google Drive Connected!</h2>
            <p style="color:#cbd5e1;">Signed in as <strong>${escapeHtml(result.email ?? 'your Google account')}</strong>.</p>
            <p style="color:#94a3b8;font-size:14px;">You can close this browser tab and return to Minecraft Server Manager.</p>
          </div>
        </body></html>`);
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      res.status(500).send(`
        <html><body style="font-family:Segoe UI,sans-serif;background:#0f172a;color:#f8fafc;padding:40px;">
          <h2 style="color:#ef4444;">Google Drive Connection Failed</h2>
          <p>${escapeHtml(msg)}</p>
        </body></html>`);
    }
  });

  // Assets (server custom icons & banners — supports local assets + pinned-TLS remote asset proxy)
  app.get('/api/assets/:fileName', async (req: AuthedRequest, res) => {
    // Require valid peer authentication whenever accessed over the external remote TLS port
    if (req.isRemoteListener) {
      const ctx = authProvider.authenticate(req);
      if (!ctx || !authProvider.hasPermission(ctx, 'server.view')) {
        res.status(401).json({ error: 'Unauthorized' });
        return;
      }
    }

    const safeName = path.basename(getParam(req, 'fileName'));
    const ext = path.extname(safeName).toLowerCase();
    if (!['.png', '.jpg', '.jpeg', '.webp', '.gif'].includes(ext)) {
      res.status(400).json({ error: 'Unsupported asset type' });
      return;
    }

    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Content-Security-Policy', "default-src 'none'");

    // Transparent remote banner/icon proxy (local desktop only!)
    if (!req.isRemoteListener && safeName.startsWith('remote__')) {
      const rest = safeName.slice('remote__'.length);
      const sep = rest.indexOf('__');
      if (sep > 0) {
        const connId = rest.slice(0, sep);
        const actualName = rest.slice(sep + 2);
        try {
          const proxied = await remoteClientManager.proxyServerRequest({
            connectionId: connId,
            remotePathAndQuery: `/api/assets/${encodeURIComponent(actualName)}`,
            method: 'GET',
          });
          res.status(proxied.status).type(proxied.contentType).send(proxied.body);
          return;
        } catch {
          res.status(404).json({ error: 'Remote asset unavailable' });
          return;
        }
      }
    }

    const fullPath = path.join(getAssetsDir(), safeName);
    if (!fs.existsSync(fullPath)) {
      res.status(404).json({ error: 'Asset not found' });
      return;
    }
    res.sendFile(fullPath);
  });

  // --- Authenticated API ---
  app.use('/api', authMiddleware);

  // Transparent Proxy Middleware for Client-Side Virtual Remote Server IDs (`rem__<connId>__<srvId>`)
  app.use('/api/servers/:id', async (req: AuthedRequest, res: Response, next: NextFunction) => {
    const virtual = parseVirtualRemoteServerId(getParam(req, 'id'));
    if (!virtual) {
      next();
      return;
    }

    // Never allow a remote peer to chain/relay through this host to another remote host!
    if (req.auth?.isRemote) {
      res.status(403).json({ error: 'Forbidden: remote relay is not permitted.' });
      return;
    }

    try {
      const subPath = req.url === '/' ? '' : req.url;
      const remotePathAndQuery = `/api/servers/${encodeURIComponent(virtual.remoteServerId)}${subPath}`;

      let bodyBuf: Buffer | undefined;
      let contentType = req.header('content-type');
      const rawBody = (req as Request & { rawBody?: Buffer }).rawBody;

      if (req.method !== 'GET' && req.method !== 'HEAD') {
        if (rawBody) {
          bodyBuf = rawBody;
        } else if (contentType && contentType.includes('multipart/form-data')) {
          // Collect raw stream for multipart uploads (mods/banners)
          const chunks: Buffer[] = [];
          await new Promise<void>((resolve, reject) => {
            req.on('data', (c: Buffer) => chunks.push(c));
            req.on('end', () => resolve());
            req.on('error', reject);
          });
          bodyBuf = Buffer.concat(chunks);
        } else if (req.body && Object.keys(req.body as object).length > 0) {
          bodyBuf = Buffer.from(JSON.stringify(req.body), 'utf8');
          contentType = 'application/json';
        }
      }

      const proxied = await remoteClientManager.proxyServerRequest({
        connectionId: virtual.connectionId,
        remotePathAndQuery,
        method: req.method,
        contentType,
        body: bodyBuf,
      });

      res.status(proxied.status).type(proxied.contentType).send(proxied.body);
    } catch (err) {
      sendError(res, err, 502);
    }
  });

  // --- Host-Only System & Settings ---
  app.get('/api/system/info', localOnly, can('server.view'), async (_req, res) => {
    try {
      const [javaInstallations, bootService] = await Promise.all([
        detectJavaInstallations(),
        getBootServiceStatus(),
      ]);
      res.json({
        javaInstallations,
        detectedNotepadPlusPlus: detectNotepadPlusPlus(),
        detectedGdriveFolders: detectGoogleDriveDesktopFolders(),
        bootService,
        dataDir: getDataDir(),
        daemonMode,
        pid: process.pid,
        startedAt,
      });
    } catch (err) {
      sendError(res, err, 500);
    }
  });

  app.get('/api/settings', localOnly, can('server.view'), (_req, res) => {
    res.json(store.getSettings());
  });

  app.put('/api/settings', localOnly, can('admin.settings'), async (req, res) => {
    try {
      const { gdriveClientSecret, cloudflareTunnelToken, ...rest } = req.body as Record<string, unknown>;
      if (typeof gdriveClientSecret === 'string' && gdriveClientSecret.trim().length > 0) {
        store.updateSecrets({ gdriveClientSecret: gdriveClientSecret.trim() });
      }
      if (typeof cloudflareTunnelToken === 'string' && cloudflareTunnelToken.trim().length > 0) {
        store.updateSecrets({ cloudflareTunnelToken: cloudflareTunnelToken.trim() });
      }
      const updated = store.updateSettings(rest);

      // Apply remote sharing listener changes live if remoteSharing was updated
      const rsm = getRemoteServerManager();
      if (rsm && rest.remoteSharing !== undefined) {
        await rsm.syncWithSettings();
      }

      res.json(updated);
    } catch (err) {
      sendError(res, err);
    }
  });

  app.post('/api/system/boot-service/install', localOnly, can('admin.settings'), async (_req, res) => {
    try {
      await installBootService();
      const status = await getBootServiceStatus();
      res.json({ ok: true, status });
    } catch (err) {
      sendError(res, err, 500);
    }
  });

  app.post('/api/system/boot-service/uninstall', localOnly, can('admin.settings'), async (_req, res) => {
    try {
      await uninstallBootService();
      const status = await getBootServiceStatus();
      res.json({ ok: true, status });
    } catch (err) {
      sendError(res, err, 500);
    }
  });

  app.post('/api/daemon/shutdown', localOnly, can('admin.settings'), (_req, res) => {
    res.json({ ok: true });
    if (onRequestShutdown) {
      setTimeout(() => onRequestShutdown(), 50);
    }
  });

  // --- Host-Only Remote Sharing Management ---
  app.get('/api/remote/status', localOnly, can('admin.settings'), async (_req, res) => {
    try {
      const rsm = getRemoteServerManager();
      if (!rsm) {
        res.status(503).json({ error: 'Remote server manager unavailable.' });
        return;
      }
      res.json(await rsm.getStatus());
    } catch (err) {
      sendError(res, err, 500);
    }
  });

  app.post('/api/remote/rotate-cert', localOnly, can('admin.settings'), async (_req, res) => {
    try {
      const rsm = getRemoteServerManager();
      if (!rsm) throw new Error('Remote server manager unavailable.');
      const cert = await rsm.rotateCertificate();
      res.json({
        fingerprintSha256: cert.fingerprintSha256,
        expiresAt: cert.expiresAt,
      });
    } catch (err) {
      sendError(res, err, 500);
    }
  });

  app.get('/api/remote/invites', localOnly, can('admin.settings'), (_req, res) => {
    res.json({ invites: sharingManager.listInvites() });
  });

  app.post('/api/remote/invites', localOnly, can('admin.settings'), async (req, res) => {
    try {
      const rsm = getRemoteServerManager();
      if (!rsm) throw new Error('Remote server manager unavailable.');
      const { label, grants, expiresInHours } = req.body as {
        label?: string;
        grants?: PeerServerGrant[];
        expiresInHours?: number;
      };
      if (!Array.isArray(grants) || grants.length === 0) {
        throw new Error('Select at least one server and role.');
      }

      const { endpoint, mode } = rsm.getInviteEndpoint();
      const cert = await rsm.ensureCert(false);
      const created = sharingManager.createInvite({
        label: label || 'Friend',
        grants,
        expiresInHours: expiresInHours ?? 24,
        endpoint,
        mode,
        certFingerprintSha256: cert.fingerprintSha256,
      });
      res.status(201).json(created);
    } catch (err) {
      sendError(res, err);
    }
  });

  app.post('/api/remote/invites/:inviteId/revoke', localOnly, can('admin.settings'), (req, res) => {
    const ok = sharingManager.revokeInvite(getParam(req, 'inviteId'));
    if (!ok) return void res.status(404).json({ error: 'Invite not found.' });
    res.json({ ok: true });
  });

  app.delete('/api/remote/invites/:inviteId', localOnly, can('admin.settings'), (req, res) => {
    const ok = sharingManager.deleteInvite(getParam(req, 'inviteId'));
    if (!ok) return void res.status(404).json({ error: 'Invite not found.' });
    res.json({ ok: true });
  });

  app.get('/api/remote/peers', localOnly, can('admin.settings'), (_req, res) => {
    res.json({ peers: sharingManager.listPeers() });
  });

  app.put('/api/remote/peers/:peerId', localOnly, can('admin.settings'), (req, res) => {
    try {
      const { grants, label } = req.body as { grants?: PeerServerGrant[]; label?: string };
      if (!Array.isArray(grants)) throw new Error('grants array is required.');
      const updated = sharingManager.updatePeerGrants(getParam(req, 'peerId'), grants, label);
      wsHub.broadcast({ type: 'servers:changed' });
      res.json(updated);
    } catch (err) {
      sendError(res, err);
    }
  });

  app.post('/api/remote/peers/:peerId/revoke', localOnly, can('admin.settings'), (req, res) => {
    const peerId = getParam(req, 'peerId');
    const ok = sharingManager.revokePeer(peerId);
    if (!ok) return void res.status(404).json({ error: 'Peer not found.' });
    wsHub.disconnectPeer(peerId);
    res.json({ ok: true });
  });

  app.delete('/api/remote/peers/:peerId', localOnly, can('admin.settings'), (req, res) => {
    const peerId = getParam(req, 'peerId');
    const ok = sharingManager.deletePeer(peerId);
    if (!ok) return void res.status(404).json({ error: 'Peer not found.' });
    wsHub.disconnectPeer(peerId);
    res.json({ ok: true });
  });

  app.get('/api/remote/audit', localOnly, can('admin.settings'), (req, res) => {
    const limit = parseInt(getQueryString(req, 'limit') || '150', 10) || 150;
    res.json({ entries: auditLog.getRecent(limit) });
  });

  app.delete('/api/remote/audit', localOnly, can('admin.settings'), (_req, res) => {
    auditLog.clear();
    res.json({ ok: true });
  });

  app.post('/api/remote/unban-ip', localOnly, can('admin.settings'), (req, res) => {
    const ip = (req.body as { ip?: string }).ip?.trim();
    if (!ip) return void res.status(400).json({ error: 'ip is required.' });
    securityGuard.unbanIp(ip);
    res.json({ ok: true });
  });

  // --- Client-Side Remote Host Connections (connecting to friends' shared servers) ---
  app.get('/api/remote-connections', localOnly, can('server.view'), (_req, res) => {
    res.json({ connections: remoteClientManager.listConnections() });
  });

  app.post('/api/remote-connections/redeem', localOnly, can('server.view'), async (req, res) => {
    try {
      const { inviteCode, deviceLabel } = req.body as { inviteCode?: string; deviceLabel?: string };
      if (!inviteCode?.trim()) throw new Error('Invite code is required.');
      const conn = await remoteClientManager.redeemAndConnect(inviteCode, deviceLabel);
      res.status(201).json(conn);
    } catch (err) {
      sendError(res, err);
    }
  });

  app.post('/api/remote-connections/:connId/reconnect', localOnly, can('server.view'), async (req, res) => {
    try {
      await remoteClientManager.reconnectConnection(getParam(req, 'connId'));
      res.json({ ok: true, connections: remoteClientManager.listConnections() });
    } catch (err) {
      sendError(res, err);
    }
  });

  app.delete('/api/remote-connections/:connId', localOnly, can('server.view'), (req, res) => {
    const removed = remoteClientManager.removeConnection(getParam(req, 'connId'));
    if (!removed) return void res.status(404).json({ error: 'Remote connection not found.' });
    res.json({ ok: true });
  });

  // --- Servers CRUD & Auto-Detection ---
  app.get('/api/servers', can('server.view'), async (req: AuthedRequest, res) => {
    try {
      const localProfiles = store.getServers();

      // Remote peers receive ONLY their explicitly granted servers, with host OS paths sanitized!
      if (req.auth?.isRemote) {
        const grants = req.auth.serverGrants ?? [];
        const grantMap = new Map(grants.map((g) => [g.serverId, g]));
        const allowed = localProfiles.filter((s) => grantMap.has(s.id));
        const states = await Promise.all(
          allowed.map((s) => processManager.getRuntimeState(s.id)),
        );
        const sanitizedProfiles = allowed.map((s) =>
          sanitizeServerProfileForPeer(s, grantMap.get(s.id)),
        );
        res.json({ profiles: sanitizedProfiles, states });
        return;
      }

      // Local owner receives all local servers + all connected remote shared servers
      const localStates = await Promise.all(
        localProfiles.map((s) => processManager.getRuntimeState(s.id)),
      );
      const remoteData = remoteClientManager.getAllRemoteServers();

      res.json({
        profiles: [...localProfiles, ...remoteData.profiles],
        states: [...localStates, ...remoteData.states],
      });
    } catch (err) {
      sendError(res, err, 500);
    }
  });

  app.post('/api/servers/detect', localOnly, can('server.view'), (req, res) => {
    try {
      const folderPath = (req.body as { path?: string }).path;
      if (!folderPath) throw new Error('Folder path is required.');
      const detected = detectServerDirectory(folderPath);
      res.json(detected);
    } catch (err) {
      sendError(res, err);
    }
  });

  app.post('/api/servers/scan', localOnly, can('server.view'), (req, res) => {
    try {
      const parentDir = (req.body as { parentDir?: string }).parentDir || 'C:\\';
      const detected = scanDirectoryForServers(parentDir);
      res.json({ servers: detected });
    } catch (err) {
      sendError(res, err);
    }
  });

  app.post('/api/servers', localOnly, can('admin.settings'), async (req, res) => {
    try {
      const body = req.body as Partial<ServerProfile>;
      if (!body.path) throw new Error('Server path is required.');
      const absPath = path.resolve(body.path);

      const existing = store
        .getServers()
        .find((s) => path.resolve(s.path).toLowerCase() === absPath.toLowerCase());
      if (existing) {
        throw new Error(`This folder is already registered as "${existing.name}".`);
      }

      const detected = detectServerDirectory(absPath);
      const loader = body.loader ?? detected.loader;
      const name = body.name?.trim() || detected.suggestedName;
      const settings = store.getSettings();
      const defaultDisplay =
        settings.defaultDisplayHost && detected.port
          ? detected.port === 25565
            ? settings.defaultDisplayHost
            : `${settings.defaultDisplayHost}:${detected.port}`
          : undefined;

      const defaultBackup = createDefaultBackupSettings();
      const profile: ServerProfile = {
        id: `srv-${crypto.randomBytes(6).toString('hex')}`,
        name,
        description: body.description ?? '',
        path: absPath,
        loader,
        mcVersion: body.mcVersion ?? detected.mcVersion,
        displayAddress: body.displayAddress ?? defaultDisplay,
        autoStartOnBoot: body.autoStartOnBoot ?? false,
        autoRestartOnCrash: body.autoRestartOnCrash ?? false,
        launch: body.launch ?? detected.launch,
        backupSettings: {
          ...defaultBackup,
          ...(body.backupSettings ?? {}),
          folderSlug: body.backupSettings?.folderSlug || sanitizeSlug(name),
        },
        ui: body.ui ?? createDefaultUiConfig(loader, name),
        createdAt: new Date().toISOString(),
      };

      store.upsertServer(profile);
      wsHub.broadcast({ type: 'servers:changed' });
      const state = await processManager.getRuntimeState(profile.id);
      res.status(201).json({ profile, state });
    } catch (err) {
      sendError(res, err);
    }
  });

  app.put('/api/servers/reorder', localOnly, can('server.customize'), (req, res) => {
    try {
      const serverIds = (req.body as { serverIds?: unknown }).serverIds;
      if (!Array.isArray(serverIds) || !serverIds.every((id) => typeof id === 'string')) {
        throw new Error('serverIds must be an array of server IDs.');
      }
      const localOnlyIds = serverIds.filter((id) => !parseVirtualRemoteServerId(id));
      const profiles = store.reorderServers(localOnlyIds);
      wsHub.broadcast({ type: 'servers:changed' });
      const remoteProfiles = remoteClientManager.getAllRemoteServers().profiles;
      res.json({ profiles: [...profiles, ...remoteProfiles] });
    } catch (err) {
      sendError(res, err);
    }
  });

  app.get('/api/servers/:id', can('server.view'), async (req: AuthedRequest, res) => {
    try {
      const id = getParam(req, 'id');
      const profile = store.getServer(id);
      if (!profile) {
        res.status(404).json({ error: 'Server not found' });
        return;
      }
      const state = await processManager.getRuntimeState(id);
      const outProfile = req.auth?.isRemote
        ? sanitizeServerProfileForPeer(
            profile,
            req.auth.serverGrants?.find((g) => g.serverId === id),
          )
        : profile;
      res.json({ profile: outProfile, state });
    } catch (err) {
      sendError(res, err, 500);
    }
  });

  app.put('/api/servers/:id', can('server.config'), async (req: AuthedRequest, res) => {
    try {
      const id = getParam(req, 'id');
      const existing = store.getServer(id);
      if (!existing) {
        res.status(404).json({ error: 'Server not found' });
        return;
      }
      const patch = req.body as Partial<ServerProfile>;
      if (patch.ui) {
        patch.ui = sanitizeUiAssetNames(patch.ui);
      }

      let nextLaunch = patch.launch ? { ...existing.launch, ...patch.launch } : existing.launch;
      let nextAutoStart = patch.autoStartOnBoot ?? existing.autoStartOnBoot;

      // CRITICAL SECURITY: Never allow a remote peer to alter server filesystem path, custom local backup
      // destination, host boot service auto-start, or any host binary/script/JVM execution target!
      if (req.auth?.isRemote) {
        delete patch.path;
        if (patch.backupSettings) {
          delete patch.backupSettings.customDir;
          delete patch.backupSettings.folderSlug;
        }
        nextAutoStart = existing.autoStartOnBoot;
        nextLaunch = {
          ...existing.launch,
          minRamMb:
            typeof patch.launch?.minRamMb === 'number' && patch.launch.minRamMb > 0
              ? patch.launch.minRamMb
              : existing.launch.minRamMb,
          maxRamMb:
            typeof patch.launch?.maxRamMb === 'number' && patch.launch.maxRamMb > 0
              ? patch.launch.maxRamMb
              : existing.launch.maxRamMb,
          gracefulStopTimeoutSec:
            typeof patch.launch?.gracefulStopTimeoutSec === 'number' &&
            patch.launch.gracefulStopTimeoutSec >= 5
              ? patch.launch.gracefulStopTimeoutSec
              : existing.launch.gracefulStopTimeoutSec,
        };
      }

      const updated: ServerProfile = {
        ...existing,
        ...patch,
        id: existing.id,
        path: existing.path,
        autoStartOnBoot: nextAutoStart,
        launch: nextLaunch,
        backupSettings: patch.backupSettings
          ? {
              ...existing.backupSettings,
              ...patch.backupSettings,
              folderSlug: existing.backupSettings.folderSlug || patch.backupSettings.folderSlug,
            }
          : existing.backupSettings,
        ui: patch.ui ? { ...existing.ui, ...patch.ui } : existing.ui,
      };
      store.upsertServer(updated);
      auditPeerAction(req, 'server.update', `Updated settings for ${existing.name}`, id);
      wsHub.broadcast({ type: 'servers:changed' });
      const state = await processManager.getRuntimeState(id);
      const outProfile = req.auth?.isRemote
        ? sanitizeServerProfileForPeer(
            updated,
            req.auth.serverGrants?.find((g) => g.serverId === id),
          )
        : updated;
      res.json({ profile: outProfile, state });
    } catch (err) {
      sendError(res, err);
    }
  });

  app.delete('/api/servers/:id', localOnly, can('admin.settings'), (req, res) => {
    const id = getParam(req, 'id');
    const status = processManager.getStatus(id);
    if (status === 'running' || status === 'starting' || status === 'stopping') {
      res.status(409).json({ error: 'Stop the server before removing it from the manager.' });
      return;
    }
    const removed = store.removeServer(id);
    if (!removed) {
      res.status(404).json({ error: 'Server not found' });
      return;
    }
    schedulerManager.reloadAll();
    wsHub.broadcast({ type: 'servers:changed' });
    res.json({ ok: true });
  });

  // Per-server UI customization
  app.put('/api/servers/:id/ui', can('server.customize'), (req: AuthedRequest, res) => {
    const id = getParam(req, 'id');
    const existing = store.getServer(id);
    if (!existing) {
      res.status(404).json({ error: 'Server not found' });
      return;
    }
    const uiPatch = sanitizeUiAssetNames(req.body as Partial<ServerUiConfig>);
    existing.ui = { ...existing.ui, ...uiPatch };
    store.upsertServer(existing);
    auditPeerAction(req, 'server.ui_update', `Updated UI theme for ${existing.name}`, id);
    wsHub.broadcast({ type: 'servers:changed' });
    res.json(existing.ui);
  });

  app.post(
    '/api/servers/:id/ui/upload-asset',
    can('server.customize'),
    uploadMemory.single('file'),
    (req: AuthedRequest, res) => {
      try {
        const id = getParam(req, 'id');
        const server = store.getServer(id);
        if (!server) {
          res.status(404).json({ error: 'Server not found' });
          return;
        }
        const file = req.file;
        const kind = (req.body as { kind?: 'icon' | 'banner' }).kind === 'banner' ? 'banner' : 'icon';
        if (!file) throw new Error('Image file is required.');
        const ext = path.extname(file.originalname).toLowerCase();
        if (!['.png', '.jpg', '.jpeg', '.webp', '.gif'].includes(ext)) {
          throw new Error('Only PNG, JPG, WEBP, or GIF images are supported.');
        }
        if (!hasValidRasterImageSignature(file.buffer, ext)) {
          throw new Error('Uploaded file does not match a valid PNG, JPG, WEBP, or GIF image signature.');
        }

        const assetName = `${id}-${kind}-${Date.now()}${ext}`;
        const dest = path.join(getAssetsDir(), assetName);
        fs.writeFileSync(dest, file.buffer);

        if (kind === 'icon') {
          server.ui.iconType = 'image';
          server.ui.iconImage = assetName;
        } else {
          server.ui.bannerType = 'image';
          server.ui.bannerImage = assetName;
        }
        store.upsertServer(server);
        auditPeerAction(req, 'server.asset_upload', `Uploaded ${kind} image`, id);
        wsHub.broadcast({ type: 'servers:changed' });
        res.json({ assetName, ui: server.ui });
      } catch (err) {
        sendError(res, err);
      }
    },
  );

  // --- Power & Live Console ---
  app.post('/api/servers/:id/power', can('server.power'), async (req: AuthedRequest, res) => {
    try {
      const id = getParam(req, 'id');
      const action = (req.body as { action?: string }).action;
      if (action === 'start') {
        await processManager.startServer(id);
      } else if (action === 'stop') {
        void processManager.stopServer(id, false);
      } else if (action === 'restart') {
        void processManager.restartServer(id);
      } else if (action === 'kill') {
        await processManager.killProcessTree(id);
      } else {
        throw new Error(`Invalid power action: ${action}`);
      }
      auditPeerAction(req, `server.power.${action}`, `Power action "${action}"`, id);
      const state = await processManager.getRuntimeState(id);
      res.json({ ok: true, state });
    } catch (err) {
      sendError(res, err);
    }
  });

  app.get('/api/servers/:id/console', can('server.console'), (req, res) => {
    const id = getParam(req, 'id');
    const limit = parseInt(getQueryString(req, 'limit') || '500', 10) || 500;
    res.json({ lines: processManager.getConsoleHistory(id, limit) });
  });

  app.delete('/api/servers/:id/console', can('server.console'), (req, res) => {
    processManager.clearConsoleHistory(getParam(req, 'id'));
    res.json({ ok: true });
  });

  app.post('/api/servers/:id/command', can('server.console'), (req: AuthedRequest, res) => {
    try {
      const id = getParam(req, 'id');
      const command = (req.body as { command?: string }).command;
      if (!command) throw new Error('Command is required.');
      processManager.sendCommand(id, command);
      auditPeerAction(req, 'server.console_command', command.slice(0, 120), id);
      res.json({ ok: true });
    } catch (err) {
      sendError(res, err);
    }
  });

  // --- Configs & server.properties ---
  app.get('/api/servers/:id/properties', can('server.config'), (req: AuthedRequest, res) => {
    try {
      const server = store.getServer(getParam(req, 'id'));
      if (!server) return void res.status(404).json({ error: 'Server not found' });
      const props = getServerProperties(server.path);
      res.json({
        ...props,
        fullPath: req.auth?.isRemote ? 'server.properties' : props.fullPath,
      });
    } catch (err) {
      sendError(res, err);
    }
  });

  app.put('/api/servers/:id/properties', can('server.config'), async (req: AuthedRequest, res) => {
    try {
      const id = getParam(req, 'id');
      const server = store.getServer(id);
      if (!server) return void res.status(404).json({ error: 'Server not found' });
      const { entries, raw } = req.body as { entries?: Record<string, string>; raw?: string };
      let result: { entries: Record<string, string>; raw: string };
      if (typeof raw === 'string') {
        writeServerTextFile(server.path, 'server.properties', raw);
        result = getServerProperties(server.path);
      } else if (entries && typeof entries === 'object') {
        result = updateServerProperties(server.path, entries);
      } else {
        throw new Error('Provide either entries or raw content.');
      }
      auditPeerAction(req, 'server.properties_save', 'Updated server.properties', id);
      await processManager.broadcastState(id);
      res.json(result);
    } catch (err) {
      sendError(res, err);
    }
  });

  app.get('/api/servers/:id/configs', can('server.config'), (req: AuthedRequest, res) => {
    try {
      const server = store.getServer(getParam(req, 'id'));
      if (!server) return void res.status(404).json({ error: 'Server not found' });
      const files = listServerConfigFiles(server.path).map((f) => ({
        ...f,
        fullPath: req.auth?.isRemote ? f.relativePath : f.fullPath,
      }));
      res.json({ files });
    } catch (err) {
      sendError(res, err);
    }
  });

  app.get('/api/servers/:id/config-file', can('server.config'), (req: AuthedRequest, res) => {
    try {
      const server = store.getServer(getParam(req, 'id'));
      if (!server) return void res.status(404).json({ error: 'Server not found' });
      const rel = getQueryString(req, 'path');
      if (!rel) throw new Error('Query parameter "path" is required.');
      const data = readStructuredConfigFile(server.path, rel);
      res.json({
        ...data,
        fullPath: req.auth?.isRemote ? data.relativePath : data.fullPath,
      });
    } catch (err) {
      sendError(res, err);
    }
  });

  app.put('/api/servers/:id/config-file', can('server.config'), (req: AuthedRequest, res) => {
    try {
      const id = getParam(req, 'id');
      const server = store.getServer(id);
      if (!server) return void res.status(404).json({ error: 'Server not found' });
      const { path: rel, raw, parsed } = req.body as { path?: string; raw?: string; parsed?: unknown };
      if (!rel) throw new Error('File path is required.');
      const saved = saveStructuredConfigFile(server.path, rel, { raw, parsed });
      auditPeerAction(req, 'server.config_save', `Saved ${rel}`, id);
      res.json(saved);
    } catch (err) {
      sendError(res, err);
    }
  });

  // --- Players ---
  app.get('/api/servers/:id/players', can('server.players'), async (req, res) => {
    try {
      const id = getParam(req, 'id');
      const server = store.getServer(id);
      if (!server) return void res.status(404).json({ error: 'Server not found' });
      const lists = readPlayerLists(server.path);
      const state = await processManager.getRuntimeState(id);
      res.json({ online: state.onlinePlayers, maxPlayers: state.maxPlayers, ...lists });
    } catch (err) {
      sendError(res, err);
    }
  });

  app.post('/api/servers/:id/players/action', can('server.players'), async (req: AuthedRequest, res) => {
    try {
      const id = getParam(req, 'id');
      const server = store.getServer(id);
      if (!server) return void res.status(404).json({ error: 'Server not found' });
      const { action, target, reason, value } = req.body as {
        action: string;
        target: string;
        reason?: string;
        value?: string;
      };
      if (!target?.trim()) throw new Error('Player name or IP is required.');
      const cleanTarget = target.trim();
      const cleanReason = reason?.replace(/[\r\n]+/g, ' ').trim();
      const cleanValue = value?.replace(/[\r\n]+/g, ' ').trim();

      if (action === 'pardon-ip') {
        if (!/^[0-9a-fA-F:.]{3,45}$/.test(cleanTarget)) {
          throw new Error('Invalid IP address format.');
        }
      } else if (!/^[A-Za-z0-9_]{1,16}$/.test(cleanTarget)) {
        throw new Error('Invalid Minecraft username (expected 1–16 letters, numbers, or underscores).');
      }

      const isRunning = processManager.getStatus(id) === 'running';

      switch (action) {
        case 'whitelist-add':
          if (isRunning) processManager.sendCommand(id, `whitelist add ${cleanTarget}`);
          else await addWhitelistOffline(server.path, cleanTarget);
          break;
        case 'whitelist-remove':
          if (isRunning) processManager.sendCommand(id, `whitelist remove ${cleanTarget}`);
          else removeWhitelistOffline(server.path, cleanTarget);
          break;
        case 'op':
          if (isRunning) processManager.sendCommand(id, `op ${cleanTarget}`);
          else await addOpOffline(server.path, cleanTarget);
          break;
        case 'deop':
          if (isRunning) processManager.sendCommand(id, `deop ${cleanTarget}`);
          else removeOpOffline(server.path, cleanTarget);
          break;
        case 'ban':
          if (isRunning) {
            processManager.sendCommand(
              id,
              cleanReason ? `ban ${cleanTarget} ${cleanReason}` : `ban ${cleanTarget}`,
            );
          } else {
            await banPlayerOffline(server.path, cleanTarget, cleanReason);
          }
          break;
        case 'pardon':
          if (isRunning) processManager.sendCommand(id, `pardon ${cleanTarget}`);
          else pardonPlayerOffline(server.path, cleanTarget);
          break;
        case 'pardon-ip':
          if (isRunning) processManager.sendCommand(id, `pardon-ip ${cleanTarget}`);
          else pardonIpOffline(server.path, cleanTarget);
          break;
        case 'kick':
          if (!isRunning) throw new Error('Server must be running to kick a player.');
          processManager.sendCommand(
            id,
            cleanReason ? `kick ${cleanTarget} ${cleanReason}` : `kick ${cleanTarget}`,
          );
          break;
        case 'gamemode': {
          if (!isRunning) throw new Error('Server must be running to change player gamemode.');
          const allowedModes = new Set(['survival', 'creative', 'adventure', 'spectator']);
          const mode = (cleanValue || 'survival').toLowerCase();
          if (!allowedModes.has(mode)) {
            throw new Error('Invalid gamemode.');
          }
          processManager.sendCommand(id, `gamemode ${mode} ${cleanTarget}`);
          break;
        }
        case 'whisper':
          if (!isRunning) throw new Error('Server must be running to message a player.');
          processManager.sendCommand(id, `tell ${cleanTarget} ${cleanValue || ''}`);
          break;
        default:
          throw new Error(`Unsupported player action: ${action}`);
      }

      auditPeerAction(req, `server.player.${action}`, `${action} ${cleanTarget}`, id);
      if (isRunning) await new Promise((r) => setTimeout(r, 350));
      const lists = readPlayerLists(server.path);
      const state = await processManager.getRuntimeState(id);
      res.json({ ok: true, online: state.onlinePlayers, ...lists });
    } catch (err) {
      sendError(res, err);
    }
  });

  // --- Mods & Plugins ---
  app.get('/api/servers/:id/mods', can('server.mods'), async (req: AuthedRequest, res) => {
    try {
      const server = store.getServer(getParam(req, 'id'));
      if (!server) return void res.status(404).json({ error: 'Server not found' });
      const kindParam = getQueryString(req, 'kind');
      const override = kindParam === 'mods' || kindParam === 'plugins' ? kindParam : undefined;
      const data = await listModsOrPlugins(server.path, server.loader, override);
      if (req.auth?.isRemote) {
        res.json({
          folder: data.folder,
          fullFolderPath: data.folder,
          summary: data.summary,
          items: data.items.map((item) => ({
            ...item,
            filePath: `${data.folder}/${item.fileName}`,
          })),
        });
        return;
      }
      res.json(data);
    } catch (err) {
      sendError(res, err);
    }
  });

  app.post('/api/servers/:id/mods/toggle', can('server.mods'), (req: AuthedRequest, res) => {
    try {
      const id = getParam(req, 'id');
      const server = store.getServer(id);
      if (!server) return void res.status(404).json({ error: 'Server not found' });
      const { fileName, kind } = req.body as { fileName?: string; kind?: 'mods' | 'plugins' };
      if (!fileName) throw new Error('fileName is required.');
      const result = toggleModOrPlugin(server.path, server.loader, fileName, kind);
      auditPeerAction(req, 'server.mod_toggle', `${result.enabled ? 'Enabled' : 'Disabled'} ${fileName}`, id);
      res.json(result);
    } catch (err) {
      sendError(res, err);
    }
  });

  app.post('/api/servers/:id/mods/upload', can('server.mods'), uploadMemory.single('file'), (req: AuthedRequest, res) => {
    try {
      const id = getParam(req, 'id');
      const server = store.getServer(id);
      if (!server) return void res.status(404).json({ error: 'Server not found' });
      const file = req.file;
      if (!file) throw new Error('JAR file is required.');
      const safeName = path.basename(file.originalname);
      if (!/\.jar$/i.test(safeName)) throw new Error('Only .jar files can be uploaded here.');
      const kind = (req.body as { kind?: 'mods' | 'plugins' }).kind;
      const dir = getModsOrPluginsDir(server.path, server.loader, kind);
      fs.writeFileSync(path.join(dir, safeName), file.buffer);
      auditPeerAction(req, 'server.mod_upload', `Uploaded ${safeName}`, id);
      res.json({ ok: true, fileName: safeName });
    } catch (err) {
      sendError(res, err);
    }
  });

  app.delete('/api/servers/:id/mods/:fileName', can('server.mods'), (req: AuthedRequest, res) => {
    try {
      const id = getParam(req, 'id');
      const server = store.getServer(id);
      if (!server) return void res.status(404).json({ error: 'Server not found' });
      const kindParam = getQueryString(req, 'kind');
      const override = kindParam === 'mods' || kindParam === 'plugins' ? kindParam : undefined;
      const fileName = decodeURIComponent(getParam(req, 'fileName'));
      deleteModOrPlugin(server.path, server.loader, fileName, override);
      auditPeerAction(req, 'server.mod_delete', `Deleted ${fileName}`, id);
      res.json({ ok: true });
    } catch (err) {
      sendError(res, err);
    }
  });

  // --- File Browser ---
  app.get('/api/servers/:id/files', can('server.files'), (req: AuthedRequest, res) => {
    try {
      const server = store.getServer(getParam(req, 'id'));
      if (!server) return void res.status(404).json({ error: 'Server not found' });
      const rel = getQueryString(req, 'path') || '';
      const rawEntries = listServerDirectory(server.path, rel);
      const entries = req.auth?.isRemote
        ? rawEntries.map((e) => ({ ...e, fullPath: e.relativePath }))
        : rawEntries;
      res.json({
        currentPath: rel,
        rootPath: req.auth?.isRemote ? '[Shared Remote Server]' : server.path,
        entries,
      });
    } catch (err) {
      sendError(res, err);
    }
  });

  app.get('/api/servers/:id/files/content', can('server.files'), (req: AuthedRequest, res) => {
    try {
      const server = store.getServer(getParam(req, 'id'));
      if (!server) return void res.status(404).json({ error: 'Server not found' });
      const rel = getQueryString(req, 'path');
      if (!rel) throw new Error('File path is required.');
      const data = readServerTextFile(server.path, rel);
      res.json({
        ...data,
        fullPath: req.auth?.isRemote ? rel : data.fullPath,
      });
    } catch (err) {
      sendError(res, err);
    }
  });

  app.put('/api/servers/:id/files/content', can('server.files'), (req: AuthedRequest, res) => {
    try {
      const id = getParam(req, 'id');
      const server = store.getServer(id);
      if (!server) return void res.status(404).json({ error: 'Server not found' });
      const { path: rel, content } = req.body as { path?: string; content?: string };
      if (!rel || typeof content !== 'string') throw new Error('path and content are required.');
      const saved = writeServerTextFile(server.path, rel, content);
      auditPeerAction(req, 'server.file_write', `Edited ${rel}`, id);
      res.json({
        ...saved,
        fullPath: req.auth?.isRemote ? rel : saved.fullPath,
      });
    } catch (err) {
      sendError(res, err);
    }
  });

  app.post('/api/servers/:id/files/mkdir', can('server.files'), (req: AuthedRequest, res) => {
    try {
      const id = getParam(req, 'id');
      const server = store.getServer(id);
      if (!server) return void res.status(404).json({ error: 'Server not found' });
      const rel = (req.body as { path?: string }).path;
      if (!rel) throw new Error('path is required.');
      createServerDirectory(server.path, rel);
      auditPeerAction(req, 'server.file_mkdir', `Created folder ${rel}`, id);
      res.json({ ok: true });
    } catch (err) {
      sendError(res, err);
    }
  });

  app.post('/api/servers/:id/files/rename', can('server.files'), (req: AuthedRequest, res) => {
    try {
      const id = getParam(req, 'id');
      const server = store.getServer(id);
      if (!server) return void res.status(404).json({ error: 'Server not found' });
      const { oldPath, newPath } = req.body as { oldPath?: string; newPath?: string };
      if (!oldPath || !newPath) throw new Error('oldPath and newPath are required.');
      renameServerPath(server.path, oldPath, newPath);
      auditPeerAction(req, 'server.file_rename', `Renamed ${oldPath} -> ${newPath}`, id);
      res.json({ ok: true });
    } catch (err) {
      sendError(res, err);
    }
  });

  app.delete('/api/servers/:id/files', can('server.files'), (req: AuthedRequest, res) => {
    try {
      const id = getParam(req, 'id');
      const server = store.getServer(id);
      if (!server) return void res.status(404).json({ error: 'Server not found' });
      const rel = getQueryString(req, 'path');
      if (!rel) throw new Error('path is required.');
      deleteServerPath(server.path, rel);
      auditPeerAction(req, 'server.file_delete', `Deleted ${rel}`, id);
      res.json({ ok: true });
    } catch (err) {
      sendError(res, err);
    }
  });

  // --- Backups & Google Drive ---
  app.get('/api/servers/:id/backups', can('server.backups'), (req: AuthedRequest, res) => {
    try {
      const id = getParam(req, 'id');
      const server = store.getServer(id);
      if (!server) return void res.status(404).json({ error: 'Server not found' });
      const backupDir = backupManager.resolveBackupDir(server);
      const backups = store.getBackups(id).map((b) => ({
        ...b,
        localPath: req.auth?.isRemote ? '[Host Backup Storage]' : b.localPath,
        existsOnDisk: fs.existsSync(b.localPath),
      }));
      res.json({
        backupDir: req.auth?.isRemote ? '[Host Backup Storage]' : backupDir,
        backups,
      });
    } catch (err) {
      sendError(res, err);
    }
  });

  app.post('/api/servers/:id/backups', can('server.backups'), async (req: AuthedRequest, res) => {
    try {
      const id = getParam(req, 'id');
      const { profile, note, uploadToCloud } = req.body as {
        profile?: BackupProfile;
        note?: string;
        uploadToCloud?: boolean;
      };
      const record = await backupManager.createBackup(id, {
        profile,
        note,
        trigger: 'manual',
        uploadToCloud,
      });
      auditPeerAction(req, 'server.backup_create', `Created ${record.profile} backup`, id);
      res.status(201).json(
        req.auth?.isRemote ? { ...record, localPath: '[Host Backup Storage]' } : record,
      );
    } catch (err) {
      sendError(res, err);
    }
  });

  app.post('/api/servers/:id/backups/scan', can('server.backups'), async (req: AuthedRequest, res) => {
    try {
      const id = getParam(req, 'id');
      const server = store.getServer(id);
      if (!server) return void res.status(404).json({ error: 'Server not found' });
      const result = await backupManager.scanAndImportBackups(id);
      auditPeerAction(
        req,
        'server.backup_scan',
        `Scanned backup folder (imported ${result.imported})`,
        id,
      );
      res.json(result);
    } catch (err) {
      sendError(res, err);
    }
  });

  app.post('/api/servers/:id/backups/:backupId/verify', can('server.backups'), async (req, res) => {
    try {
      const id = getParam(req, 'id');
      const backupId = getParam(req, 'backupId');
      const existing = store.getBackup(backupId);
      if (!existing || existing.serverId !== id) {
        res.status(404).json({ error: 'Backup not found for this server.' });
        return;
      }
      const result = await backupManager.verifyExistingBackup(backupId);
      res.json(result);
    } catch (err) {
      sendError(res, err);
    }
  });

  app.post('/api/servers/:id/backups/:backupId/upload', can('server.backups'), async (req: AuthedRequest, res) => {
    try {
      const id = getParam(req, 'id');
      const backupId = getParam(req, 'backupId');
      const existing = store.getBackup(backupId);
      if (!existing || existing.serverId !== id) {
        res.status(404).json({ error: 'Backup not found for this server.' });
        return;
      }
      const updated = await backupManager.uploadBackupToCloud(backupId);
      auditPeerAction(req, 'server.backup_upload', `Uploaded backup to cloud`, id);
      res.json(req.auth?.isRemote ? { ...updated, localPath: '[Host Backup Storage]' } : updated);
    } catch (err) {
      sendError(res, err);
    }
  });

  app.post('/api/servers/:id/backups/:backupId/download', can('server.backups'), async (req: AuthedRequest, res) => {
    try {
      const id = getParam(req, 'id');
      const backupId = getParam(req, 'backupId');
      const existing = store.getBackup(backupId);
      if (!existing || existing.serverId !== id) {
        res.status(404).json({ error: 'Backup not found for this server.' });
        return;
      }
      const updated = await backupManager.downloadBackupFromCloud(id, backupId);
      auditPeerAction(req, 'server.backup_download', `Downloaded cloud backup ${backupId}`, id);
      res.json(req.auth?.isRemote ? { ...updated, localPath: '[Host Backup Storage]' } : updated);
    } catch (err) {
      sendError(res, err);
    }
  });

  app.post('/api/servers/:id/backups/:backupId/restore', can('server.backups'), async (req: AuthedRequest, res) => {
    try {
      const id = getParam(req, 'id');
      const backupId = getParam(req, 'backupId');
      const confirmationText = (req.body as { confirmationText?: string }).confirmationText || '';
      const result = await backupManager.restoreBackup(id, backupId, confirmationText);
      auditPeerAction(req, 'server.backup_restore', `Restored backup ${backupId}`, id);
      res.json({ ok: true, ...result });
    } catch (err) {
      sendError(res, err);
    }
  });

  app.delete('/api/servers/:id/backups/:backupId', can('server.backups'), (req: AuthedRequest, res) => {
    try {
      const id = getParam(req, 'id');
      const backupId = getParam(req, 'backupId');
      const existing = store.getBackup(backupId);
      if (!existing || existing.serverId !== id) {
        res.status(404).json({ error: 'Backup not found for this server.' });
        return;
      }
      const result = backupManager.deleteBackup(backupId);
      auditPeerAction(
        req,
        'server.backup_delete',
        result.keptCloudRecord
          ? `Deleted local copy of backup ${backupId} (kept cloud record)`
          : `Deleted backup ${backupId}`,
        id,
      );
      res.json({ ok: true, keptCloudRecord: result.keptCloudRecord });
    } catch (err) {
      sendError(res, err);
    }
  });

  // Google Drive Cloud endpoints (strictly host-only)
  app.post('/api/cloud/gdrive/auth-url', localOnly, can('admin.settings'), (_req, res) => {
    try {
      res.json(cloudService.beginOAuthFlow());
    } catch (err) {
      sendError(res, err);
    }
  });

  app.post('/api/cloud/gdrive/disconnect', localOnly, can('admin.settings'), (_req, res) => {
    cloudService.disconnect();
    res.json({ ok: true, settings: store.getSettings() });
  });

  app.get('/api/cloud/gdrive/quota', localOnly, can('server.backups'), async (_req, res) => {
    try {
      const quota = await cloudService.getDriveQuota();
      res.json(quota);
    } catch (err) {
      sendError(res, err);
    }
  });

  // --- Schedules ---
  app.get('/api/servers/:id/schedules', can('server.schedules'), (req, res) => {
    res.json({ tasks: schedulerManager.getTasksWithNextRun(getParam(req, 'id')) });
  });

  app.post('/api/schedules/validate-cron', can('server.schedules'), (req, res) => {
    const cron = (req.body as { cron?: string }).cron || '';
    res.json(schedulerManager.validateCron(cron));
  });

  app.post('/api/servers/:id/schedules', can('server.schedules'), (req: AuthedRequest, res) => {
    try {
      const serverId = getParam(req, 'id');
      if (!store.getServer(serverId)) return void res.status(404).json({ error: 'Server not found' });
      const body = req.body as Partial<ScheduleTask>;
      const trigger = body.trigger === 'on-server-stop' ? 'on-server-stop' : 'cron';
      const action = trigger === 'on-server-stop' ? 'backup' : body.action;

      if (!body.name || !action) {
        throw new Error('name and action are required.');
      }

      let cronExpr = '';
      let nextRunAt: string | undefined;
      if (trigger === 'cron') {
        if (!body.cron?.trim()) {
          throw new Error('cron expression is required for time-based schedules.');
        }
        const check = schedulerManager.validateCron(body.cron);
        if (!check.valid) throw new Error(`Invalid cron expression: ${check.error}`);
        cronExpr = body.cron.trim();
        nextRunAt = check.nextRunAt;
      }

      const task: ScheduleTask = {
        id: `sch-${crypto.randomBytes(5).toString('hex')}`,
        serverId,
        name: body.name.trim(),
        enabled: body.enabled ?? true,
        trigger,
        cron: cronExpr,
        action,
        payload: body.payload ?? {},
        nextRunAt,
      };
      store.upsertSchedule(task);
      schedulerManager.reloadAll();
      auditPeerAction(req, 'server.schedule_create', `Created schedule "${task.name}"`, serverId);
      wsHub.broadcast({ type: 'schedule:updated', serverId });
      res.status(201).json(task);
    } catch (err) {
      sendError(res, err);
    }
  });

  app.put('/api/servers/:id/schedules/:taskId', can('server.schedules'), (req: AuthedRequest, res) => {
    try {
      const serverId = getParam(req, 'id');
      const taskId = getParam(req, 'taskId');
      const existing = store.getSchedule(taskId);
      if (!existing || existing.serverId !== serverId) {
        res.status(404).json({ error: 'Schedule task not found' });
        return;
      }
      const patch = req.body as Partial<ScheduleTask>;
      const nextTrigger = patch.trigger ?? existing.trigger ?? 'cron';
      const nextAction = nextTrigger === 'on-server-stop' ? 'backup' : (patch.action ?? existing.action);
      let nextCron = patch.cron !== undefined ? patch.cron.trim() : existing.cron;
      let nextRunAt = existing.nextRunAt;

      if (nextTrigger === 'cron') {
        if (!nextCron) {
          throw new Error('cron expression is required for time-based schedules.');
        }
        const check = schedulerManager.validateCron(nextCron);
        if (!check.valid) throw new Error(`Invalid cron expression: ${check.error}`);
        nextRunAt = check.nextRunAt;
      } else {
        nextCron = '';
        nextRunAt = undefined;
      }

      const updated: ScheduleTask = {
        ...existing,
        ...patch,
        id: existing.id,
        serverId: existing.serverId,
        trigger: nextTrigger,
        action: nextAction,
        cron: nextCron,
        nextRunAt,
        payload: patch.payload ? { ...existing.payload, ...patch.payload } : existing.payload,
      };
      store.upsertSchedule(updated);
      schedulerManager.reloadAll();
      auditPeerAction(req, 'server.schedule_update', `Updated schedule "${updated.name}"`, serverId);
      wsHub.broadcast({ type: 'schedule:updated', serverId });
      res.json(updated);
    } catch (err) {
      sendError(res, err);
    }
  });

  app.delete('/api/servers/:id/schedules/:taskId', can('server.schedules'), (req: AuthedRequest, res) => {
    const serverId = getParam(req, 'id');
    const taskId = getParam(req, 'taskId');
    const existing = store.getSchedule(taskId);
    if (!existing || existing.serverId !== serverId) {
      res.status(404).json({ error: 'Schedule task not found' });
      return;
    }
    store.removeSchedule(taskId);
    schedulerManager.reloadAll();
    auditPeerAction(req, 'server.schedule_delete', `Deleted schedule`, serverId);
    wsHub.broadcast({ type: 'schedule:updated', serverId });
    res.json({ ok: true });
  });

  app.post('/api/servers/:id/schedules/:taskId/run', can('server.schedules'), async (req: AuthedRequest, res) => {
    try {
      const serverId = getParam(req, 'id');
      const taskId = getParam(req, 'taskId');
      const existing = store.getSchedule(taskId);
      if (!existing || existing.serverId !== serverId) {
        res.status(404).json({ error: 'Schedule task not found' });
        return;
      }
      auditPeerAction(req, 'server.schedule_run', `Triggered schedule ${taskId}`, serverId);
      void schedulerManager.executeTask(taskId);
      res.json({ ok: true });
    } catch (err) {
      sendError(res, err);
    }
  });

  return app;
}
