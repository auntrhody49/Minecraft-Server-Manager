import https from 'node:https';
import type express from 'express';
import type { RemoteSharingStatus } from '@msm/shared';
import type { AuthedRequest } from '../auth/middleware.js';
import type { DataStore } from '../config/store.js';
import type { WsHub } from '../ws/hub.js';
import type { AuditLog } from './auditLog.js';
import type { RemoteSecurityGuard } from './securityGuard.js';
import { ensureTlsCertificate, type TlsCertificateBundle } from './tlsCert.js';
import { CloudflareTunnelManager } from './tunnelManager.js';

export class RemoteServerManager {
  private httpsServer: https.Server | null = null;
  private certBundle: TlsCertificateBundle | null = null;
  private listeningPort: number | null = null;
  private readonly tunnel = new CloudflareTunnelManager();

  constructor(
    private readonly store: DataStore,
    private readonly app: express.Express,
    private readonly securityGuard: RemoteSecurityGuard,
    private readonly wsHub: WsHub,
    private readonly auditLog: AuditLog,
  ) {}

  async ensureCert(forceRegenerate = false): Promise<TlsCertificateBundle> {
    const publicHost = this.store.getSettings().remoteSharing.publicHost;
    this.certBundle = await ensureTlsCertificate(publicHost, forceRegenerate);
    return this.certBundle;
  }

  getCertBundle(): TlsCertificateBundle | null {
    return this.certBundle;
  }

  isListening(): boolean {
    return Boolean(this.httpsServer && this.httpsServer.listening);
  }

  async syncWithSettings(): Promise<RemoteSharingStatus> {
    const cfg = this.store.getSettings().remoteSharing;
    if (!cfg.enabled) {
      await this.stop();
      return this.getStatus();
    }
    await this.start();
    return this.getStatus();
  }

  async start(): Promise<void> {
    await this.stop();
    const cfg = this.store.getSettings().remoteSharing;
    const cert = await this.ensureCert(false);
    const guardMw = this.securityGuard.middleware();

    const server = https.createServer(
      {
        cert: cert.certPem,
        key: cert.keyPem,
        minVersion: cfg.mode === 'direct' ? 'TLSv1.3' : 'TLSv1.2',
      },
      (req, res) => {
        // Mark request as coming from the external Remote Sharing port so local owner token is NEVER accepted
        (req as unknown as AuthedRequest).isRemoteListener = true;
        guardMw(req as unknown as express.Request, res as unknown as express.Response, () => {
          this.app(req as unknown as express.Request, res as unknown as express.Response);
        });
      },
    );

    const bindAddr =
      process.env.MSM_REMOTE_BIND_HOST ||
      (cfg.mode === 'cloudflare-tunnel' ? '127.0.0.1' : '0.0.0.0');
    await new Promise<void>((resolve, reject) => {
      server.once('error', reject);
      server.listen(cfg.port, bindAddr, () => {
        server.off('error', reject);
        resolve();
      });
    });

    const addr = server.address();
    this.httpsServer = server;
    this.listeningPort = typeof addr === 'object' && addr ? addr.port : cfg.port;
    this.wsHub.attachRemote(server);

    if (cfg.mode === 'cloudflare-tunnel') {
      const secrets = this.store.getSecrets();
      try {
        await this.tunnel.start({
          binaryPath: cfg.cloudflareTunnel.binaryPath,
          localHttpsPort: cfg.port,
          namedToken: secrets.cloudflareTunnelToken,
          customHostname: cfg.cloudflareTunnel.customHostname,
        });
      } catch (err) {
        console.error('[remote] Cloudflare tunnel failed to start:', err);
      }
    }

    this.auditLog.record({
      ip: '127.0.0.1',
      actorType: 'local',
      action: 'remote.started',
      detail: `Remote TLS server started on ${bindAddr}:${cfg.port} (mode=${cfg.mode})`,
      outcome: 'ok',
    });
  }

  async stop(): Promise<void> {
    this.tunnel.stop();
    this.wsHub.detachRemote();
    if (this.httpsServer) {
      const srv = this.httpsServer;
      this.httpsServer = null;
      this.listeningPort = null;
      srv.closeAllConnections();
      await new Promise<void>((resolve) => srv.close(() => resolve()));
    }
  }

  async rotateCertificate(): Promise<TlsCertificateBundle> {
    const cert = await this.ensureCert(true);
    this.auditLog.record({
      ip: '127.0.0.1',
      actorType: 'local',
      action: 'security.cert_rotated',
      detail: `Generated new TLS certificate (${cert.fingerprintSha256.slice(0, 23)}...)`,
      outcome: 'ok',
    });
    if (this.store.getSettings().remoteSharing.enabled) {
      await this.start();
    }
    return cert;
  }

  getInviteEndpoint(): { endpoint: string; mode: 'direct' | 'cloudflare-tunnel' } {
    const cfg = this.store.getSettings().remoteSharing;
    if (cfg.mode === 'cloudflare-tunnel') {
      const url = this.tunnel.getUrl() || (cfg.cloudflareTunnel.customHostname ? `https://${cfg.cloudflareTunnel.customHostname.replace(/^https?:\/\//i, '')}` : '');
      if (!url) {
        throw new Error('Cloudflare Tunnel is not active yet. Enable Remote Sharing and wait for a tunnel URL.');
      }
      return { endpoint: url.replace(/\/+$/, ''), mode: 'cloudflare-tunnel' };
    }

    const host = cfg.publicHost.trim() || this.store.getSettings().defaultDisplayHost.trim();
    if (!host) {
      throw new Error(
        'Set your Public Hostname or DDNS address (e.g. play.example.com) in Settings → Remote Sharing before creating an invite.',
      );
    }
    const cleanHost = host.replace(/^https?:\/\//i, '').replace(/\/+$/, '');
    const hasPort = /:\d+$/.test(cleanHost);
    return {
      endpoint: hasPort ? `https://${cleanHost}` : `https://${cleanHost}:${cfg.port}`,
      mode: 'direct',
    };
  }

  async getStatus(): Promise<RemoteSharingStatus> {
    const cfg = this.store.getSettings().remoteSharing;
    const cert = this.certBundle ?? (await this.ensureCert(false));
    const cloudflaredDetected = Boolean(await this.tunnel.detectBinary(cfg.cloudflareTunnel.binaryPath));

    return {
      listening: this.isListening(),
      port: this.listeningPort ?? cfg.port,
      mode: cfg.mode,
      certFingerprintSha256: cert.fingerprintSha256,
      certExpiresAt: cert.expiresAt,
      tunnelActive: this.tunnel.isActive(),
      tunnelUrl: this.tunnel.getUrl(),
      tunnelError: this.tunnel.getError(),
      cloudflaredDetected,
      activePeerSockets: this.wsHub.getActivePeerSocketCount(),
      bannedIps: this.securityGuard.getBannedIps(),
    };
  }
}
