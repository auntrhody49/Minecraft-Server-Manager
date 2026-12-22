import type { Server as HttpServer, IncomingMessage } from 'node:http';
import type { Server as HttpsServer } from 'node:https';
import crypto from 'node:crypto';
import { WebSocket, WebSocketServer } from 'ws';
import type { AuthContext, Permission, WsEvent } from '@msm/shared';
import type { RemoteSecurityGuard } from '../remote/securityGuard.js';
import type { SharingManager } from '../remote/sharingManager.js';

interface ConnectedClient {
  ws: WebSocket;
  auth: AuthContext;
  ip: string;
}

const MAX_REMOTE_SOCKETS_PER_IP = 5;

function isAllowedLocalOrigin(origin: string | undefined): boolean {
  if (!origin || origin === 'null' || origin.startsWith('file://')) return true;
  try {
    const parsed = new URL(origin);
    return (
      (parsed.protocol === 'http:' || parsed.protocol === 'https:') &&
      (parsed.hostname === '127.0.0.1' || parsed.hostname === 'localhost' || parsed.hostname === '[::1]')
    );
  } catch {
    return false;
  }
}

function safeTokenMatch(a: string | null, b: string): boolean {
  if (!a) return false;
  const bufA = Buffer.from(a, 'utf8');
  const bufB = Buffer.from(b, 'utf8');
  if (bufA.length !== bufB.length) return false;
  return crypto.timingSafeEqual(bufA, bufB);
}

function extractWsClientIp(req: IncomingMessage, trustCfHeader: boolean): string {
  const rawSocket = (req.socket.remoteAddress || 'unknown').replace(/^::ffff:/, '');
  const cfHeader = req.headers['cf-connecting-ip'];
  if (
    trustCfHeader &&
    (rawSocket === '127.0.0.1' || rawSocket === '::1') &&
    typeof cfHeader === 'string' &&
    cfHeader.trim()
  ) {
    return cfHeader.trim();
  }
  return rawSocket;
}

export class WsHub {
  private localWss: WebSocketServer | null = null;
  private remoteWss: WebSocketServer | null = null;
  private readonly clients = new Set<ConnectedClient>();

  constructor(
    private readonly daemonToken: string,
    private readonly startedAt: string,
    private readonly daemonMode: 'service' | 'standalone',
    private readonly sharingManager?: SharingManager,
    private readonly securityGuard?: RemoteSecurityGuard,
    private readonly isCloudflareTunnelMode?: () => boolean,
  ) {}

  attach(server: HttpServer): void {
    this.localWss = new WebSocketServer({ server, path: '/ws' });
    this.localWss.on('connection', (ws, req) => {
      if (!isAllowedLocalOrigin(req.headers.origin)) {
        ws.close(4003, 'Forbidden Origin');
        return;
      }
      try {
        const url = new URL(req.url || '/', 'http://127.0.0.1');
        const token = url.searchParams.get('token');
        const allowNoToken = process.env.MSM_ALLOW_LOCAL_NO_TOKEN === '1';
        if (!allowNoToken && !safeTokenMatch(token, this.daemonToken)) {
          ws.close(4001, 'Unauthorized');
          return;
        }
      } catch {
        ws.close(4000, 'Bad Request');
        return;
      }

      const client: ConnectedClient = {
        ws,
        ip: '127.0.0.1',
        auth: {
          userId: 'local-owner',
          displayName: 'Local Owner',
          role: 'owner',
          isRemote: false,
          permissions: [],
        },
      };
      this.registerClient(client);
    });
  }

  /**
   * Attaches a hardened WebSocket endpoint to the external TLS Remote Sharing server.
   * Strictly requires a valid non-revoked Peer Token and filters all broadcasts by RBAC grants.
   */
  attachRemote(server: HttpsServer): void {
    this.detachRemote();
    this.remoteWss = new WebSocketServer({ server, path: '/ws' });

    this.remoteWss.on('connection', (ws, req) => {
      const ip = extractWsClientIp(req, Boolean(this.isCloudflareTunnelMode?.()));

      if (this.securityGuard && !this.securityGuard.isIpAllowed(ip)) {
        ws.close(4003, 'Access denied');
        return;
      }

      if (this.securityGuard?.isIpBanned(ip)) {
        ws.close(4029, 'IP temporarily locked out');
        return;
      }

      // Enforce per-IP concurrent socket cap
      let sameIpCount = 0;
      for (const c of this.clients) {
        if (c.auth.isRemote && c.ip === ip) sameIpCount++;
      }
      if (sameIpCount >= MAX_REMOTE_SOCKETS_PER_IP) {
        ws.close(4029, 'Too many concurrent connections');
        return;
      }

      let peerToken = '';
      try {
        const headerToken = req.headers['x-msm-peer-token'];
        if (typeof headerToken === 'string') {
          peerToken = headerToken;
        } else {
          const url = new URL(req.url || '/', 'https://127.0.0.1');
          peerToken = url.searchParams.get('peerToken') || '';
        }
      } catch {
        ws.close(4000, 'Bad Request');
        return;
      }

      const auth = this.sharingManager?.authenticatePeerToken(peerToken, ip);
      if (!auth) {
        this.securityGuard?.recordAuthFailure(ip, 'Invalid WebSocket peer token');
        ws.close(4001, 'Unauthorized');
        return;
      }

      this.securityGuard?.recordAuthSuccess(ip);
      this.registerClient({ ws, auth, ip });
    });
  }

  detachRemote(): void {
    for (const c of Array.from(this.clients)) {
      if (c.auth.isRemote) {
        try {
          c.ws.close(1001, 'Remote sharing disabled');
        } catch {
          // ignore
        }
        this.clients.delete(c);
      }
    }
    this.remoteWss?.close();
    this.remoteWss = null;
  }

  disconnectPeer(peerId: string): void {
    for (const c of Array.from(this.clients)) {
      if (c.auth.isRemote && c.auth.userId === peerId) {
        try {
          c.ws.close(4003, 'Access revoked');
        } catch {
          // ignore
        }
        this.clients.delete(c);
      }
    }
  }

  getActivePeerSocketCount(): number {
    let count = 0;
    for (const c of this.clients) {
      if (c.auth.isRemote && c.ws.readyState === WebSocket.OPEN) count++;
    }
    return count;
  }

  private registerClient(client: ConnectedClient): void {
    this.clients.add(client);
    this.send(client.ws, {
      type: 'hello',
      daemonVersion: '0.1.0',
      pid: process.pid,
      startedAt: this.startedAt,
      mode: this.daemonMode,
    });

    client.ws.on('close', () => {
      this.clients.delete(client);
    });
    client.ws.on('error', () => {
      this.clients.delete(client);
    });
  }

  private send(ws: WebSocket, event: WsEvent): void {
    if (ws.readyState === WebSocket.OPEN) {
      ws.send(JSON.stringify(event));
    }
  }

  private peerCanReceive(auth: AuthContext, event: WsEvent): boolean {
    if (!auth.isRemote) return true;
    const hasGrant = (serverId: string, perm: Permission) => {
      const g = auth.serverGrants?.find((item) => item.serverId === serverId);
      return Boolean(g && g.permissions.includes(perm));
    };

    switch (event.type) {
      case 'server:state':
        return hasGrant(event.state.serverId, 'server.view');
      case 'server:console':
        return hasGrant(event.serverId, 'server.console');
      case 'backup:progress':
        return hasGrant(event.progress.serverId, 'server.backups');
      case 'schedule:updated':
        return hasGrant(event.serverId, 'server.schedules');
      case 'servers:changed':
        return true;
      case 'toast':
        return false; // Host system toasts never leak to remote peers
      default:
        return true;
    }
  }

  broadcast(event: WsEvent): void {
    if (this.clients.size === 0) return;
    const payload = JSON.stringify(event);
    for (const c of this.clients) {
      if (c.ws.readyState !== WebSocket.OPEN) continue;
      if (!this.peerCanReceive(c.auth, event)) continue;
      c.ws.send(payload);
    }
  }

  close(): void {
    for (const c of this.clients) {
      c.ws.close();
    }
    this.clients.clear();
    this.localWss?.close();
    this.remoteWss?.close();
  }
}
