import crypto from 'node:crypto';
import fs from 'node:fs';
import https from 'node:https';
import path from 'node:path';
import type { Duplex } from 'node:stream';
import tls from 'node:tls';
import { WebSocket } from 'ws';
import type {
  ConsoleLine,
  Permission,
  RemoteHostConnection,
  ServerProfile,
  ServerRuntimeState,
  ShareRolePreset,
  WsEvent,
} from '@msm/shared';
import { getDataDir } from '../config/paths.js';
import type { DataStore } from '../config/store.js';
import type { WsHub } from '../ws/hub.js';
import { decodeInviteCode } from './sharingManager.js';

export const REMOTE_ID_PREFIX = 'rem__';

export function makeVirtualRemoteServerId(connectionId: string, remoteServerId: string): string {
  return `${REMOTE_ID_PREFIX}${connectionId}__${remoteServerId}`;
}

export function parseVirtualRemoteServerId(
  id: string,
): { connectionId: string; remoteServerId: string } | null {
  if (!id.startsWith(REMOTE_ID_PREFIX)) return null;
  const rest = id.slice(REMOTE_ID_PREFIX.length);
  const idx = rest.indexOf('__');
  if (idx <= 0) return null;
  return {
    connectionId: rest.slice(0, idx),
    remoteServerId: rest.slice(idx + 2),
  };
}

interface StoredRemoteConnection {
  id: string;
  hostLabel: string;
  mode: 'direct' | 'cloudflare-tunnel';
  endpointUrl: string;
  certFingerprintSha256?: string;
  peerLabel: string;
  connectedAt: string;
}

interface ActiveConnectionRuntime {
  conn: StoredRemoteConnection;
  status: RemoteHostConnection['status'];
  lastError?: string;
  ws: WebSocket | null;
  reconnectTimer: NodeJS.Timeout | null;
  profiles: ServerProfile[];
  states: Map<string, ServerRuntimeState>;
  consoles: Map<string, ConsoleLine[]>;
}

function safeEqualFingerprint(actual: string, expected: string): boolean {
  const normA = actual.replace(/[^0-9A-Fa-f]/g, '').toUpperCase();
  const normB = expected.replace(/[^0-9A-Fa-f]/g, '').toUpperCase();
  if (normA.length !== normB.length || normA.length !== 64) return false;
  return crypto.timingSafeEqual(Buffer.from(normA, 'utf8'), Buffer.from(normB, 'utf8'));
}

/**
 * Creates an HTTPS Agent that strictly verifies the remote host's exact SHA-256
 * TLS certificate fingerprint on `secureConnect` BEFORE releasing the socket to
 * HTTP/WebSocket writers — guaranteeing ZERO credentials ever leave the wire on mismatch.
 */
function createPinnedHttpsAgent(expectedFingerprintSha256?: string): https.Agent {
  if (!expectedFingerprintSha256) {
    return new https.Agent({ rejectUnauthorized: true, minVersion: 'TLSv1.2' });
  }

  const expectedPin = expectedFingerprintSha256;

  class PinnedTlsAgent extends https.Agent {
    override createConnection(
      options: https.RequestOptions,
      callback?: (err: Error | null, stream: Duplex) => void,
    ): Duplex | null {
      const host = String(options.host || options.hostname || '127.0.0.1');
      const port = Number(options.port) || 443;
      const isIp = /^[\d.]+$/.test(host) || host.includes(':');

      const socket = tls.connect({
        host,
        port,
        ...(isIp ? {} : { servername: host }),
        rejectUnauthorized: false,
        minVersion: 'TLSv1.2',
      });

      let settled = false;
      const fail = (err: Error) => {
        if (settled) return;
        settled = true;
        callback?.(err, socket);
      };

      socket.once('secureConnect', () => {
        const cert = socket.getPeerCertificate(true);
        const fp = cert?.fingerprint256 || '';
        if (!safeEqualFingerprint(fp, expectedPin)) {
          const mismatchErr = new Error(
            `TLS certificate fingerprint mismatch (expected ${expectedPin.slice(0, 23)}..., received ${fp.slice(0, 23) || 'none'}). Connection aborted for security.`,
          );
          socket.destroy(mismatchErr);
          fail(mismatchErr);
          return;
        }
        if (!settled) {
          settled = true;
          callback?.(null, socket);
        }
      });

      socket.once('error', (err) => {
        fail(err);
      });

      // Returning null tells Node http.Agent to wait strictly for callback(err, socket)
      // before sending ANY HTTP headers or credentials over the wire!
      return null;
    }
  }

  return new PinnedTlsAgent({ keepAlive: false });
}

export interface ProxyHttpResponse {
  status: number;
  contentType: string;
  body: Buffer;
}

/**
 * Performs an HTTPS request to a remote Minecraft Server Manager daemon using
 * strict SHA-256 certificate pinning (for Direct PF) or public CA TLS (for Cloudflare Tunnel).
 */
export function pinnedHttpsRequest(params: {
  url: string;
  method?: string;
  headers?: Record<string, string>;
  body?: Buffer | string;
  expectedFingerprintSha256?: string;
  timeoutMs?: number;
}): Promise<ProxyHttpResponse> {
  return new Promise((resolve, reject) => {
    const parsed = new URL(params.url);
    const agent = createPinnedHttpsAgent(params.expectedFingerprintSha256);

    const req = https.request(
      {
        protocol: parsed.protocol,
        hostname: parsed.hostname,
        port: parsed.port || 443,
        path: `${parsed.pathname}${parsed.search}`,
        method: params.method || 'GET',
        headers: params.headers,
        timeout: params.timeoutMs ?? 20000,
        agent,
      },
      (res) => {
        const chunks: Buffer[] = [];
        res.on('data', (c: Buffer) => chunks.push(c));
        res.on('end', () => {
          resolve({
            status: res.statusCode ?? 500,
            contentType: String(res.headers['content-type'] || 'application/json'),
            body: Buffer.concat(chunks),
          });
        });
      },
    );

    req.on('timeout', () => {
      req.destroy(new Error('Remote host request timed out.'));
    });
    req.on('error', (err) => reject(err));

    if (params.body) req.write(params.body);
    req.end();
  });
}

function writeJsonAtomic(filePath: string, data: unknown): void {
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  const tmp = `${filePath}.${process.pid}.${Date.now()}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(data, null, 2), 'utf8');
  fs.renameSync(tmp, filePath);
}

/**
 * Client-side manager for connecting to friends' shared Minecraft Server Manager hosts.
 * Keeps peer tokens encrypted in secrets.enc.json, enforces TLS certificate pinning,
 * proxies REST requests cleanly, and merges live remote WebSocket streams into local WsHub.
 */
export class RemoteClientManager {
  private readonly storePath: string;
  private readonly runtimes = new Map<string, ActiveConnectionRuntime>();

  constructor(
    private readonly store: DataStore,
    private readonly wsHub: WsHub,
  ) {
    this.storePath = path.join(getDataDir(), 'remote-connections.json');
    this.loadSaved();
  }

  private loadSaved(): void {
    try {
      if (!fs.existsSync(this.storePath)) return;
      const list = JSON.parse(fs.readFileSync(this.storePath, 'utf8')) as StoredRemoteConnection[];
      if (!Array.isArray(list)) return;
      for (const conn of list) {
        this.runtimes.set(conn.id, {
          conn,
          status: 'disconnected',
          ws: null,
          reconnectTimer: null,
          profiles: [],
          states: new Map(),
          consoles: new Map(),
        });
      }
    } catch {
      // ignore
    }
  }

  private saveConnections(): void {
    const list = Array.from(this.runtimes.values()).map((r) => r.conn);
    writeJsonAtomic(this.storePath, list);
  }

  private getPeerToken(connectionId: string): string | undefined {
    return this.store.getSecrets().remoteConnectionTokens?.[connectionId];
  }

  private setPeerToken(connectionId: string, token: string | undefined): void {
    const existing = { ...(this.store.getSecrets().remoteConnectionTokens ?? {}) };
    if (token) existing[connectionId] = token;
    else delete existing[connectionId];
    this.store.updateSecrets({ remoteConnectionTokens: existing });
  }

  startAll(): void {
    for (const id of this.runtimes.keys()) {
      void this.connectRuntime(id);
    }
  }

  stopAll(): void {
    for (const rt of this.runtimes.values()) {
      if (rt.reconnectTimer) clearTimeout(rt.reconnectTimer);
      rt.reconnectTimer = null;
      rt.ws?.close();
      rt.ws = null;
    }
  }

  listConnections(): RemoteHostConnection[] {
    return Array.from(this.runtimes.values()).map((rt) => ({
      ...rt.conn,
      status: rt.status,
      lastError: rt.lastError,
      serverCount: rt.profiles.length,
    }));
  }

  getAllRemoteServers(): { profiles: ServerProfile[]; states: ServerRuntimeState[] } {
    const profiles: ServerProfile[] = [];
    const states: ServerRuntimeState[] = [];
    for (const rt of this.runtimes.values()) {
      for (const p of rt.profiles) {
        profiles.push(p);
        const st = rt.states.get(p.id);
        if (st) states.push(st);
      }
    }
    return { profiles, states };
  }

  getRemoteConsoleHistory(virtualServerId: string): ConsoleLine[] {
    const parsed = parseVirtualRemoteServerId(virtualServerId);
    if (!parsed) return [];
    return this.runtimes.get(parsed.connectionId)?.consoles.get(virtualServerId) ?? [];
  }

  async redeemAndConnect(inviteCode: string, deviceLabel?: string): Promise<RemoteHostConnection> {
    const decoded = decodeInviteCode(inviteCode);
    const redeemUrl = `${decoded.endpoint.replace(/\/+$/, '')}/api/remote/redeem`;

    const res = await pinnedHttpsRequest({
      url: redeemUrl,
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        secret: decoded.secret,
        deviceLabel: deviceLabel?.trim() || 'Minecraft Server Manager Desktop',
      }),
      expectedFingerprintSha256: decoded.mode === 'direct' ? decoded.fingerprint : undefined,
    });

    const parsedBody = JSON.parse(res.body.toString('utf8') || '{}') as {
      error?: string;
      peerToken?: string;
      peerLabel?: string;
      hostLabel?: string;
    };

    if (res.status < 200 || res.status >= 300 || !parsedBody.peerToken) {
      throw new Error(parsedBody.error || `Invite redemption failed (HTTP ${res.status}).`);
    }

    const id = `rconn-${crypto.randomBytes(5).toString('hex')}`;
    const conn: StoredRemoteConnection = {
      id,
      hostLabel: parsedBody.hostLabel || decoded.hostLabel || 'Shared Host',
      mode: decoded.mode,
      endpointUrl: decoded.endpoint.replace(/\/+$/, ''),
      certFingerprintSha256: decoded.mode === 'direct' ? decoded.fingerprint : undefined,
      peerLabel: parsedBody.peerLabel || 'Shared Peer',
      connectedAt: new Date().toISOString(),
    };

    this.setPeerToken(id, parsedBody.peerToken);
    this.runtimes.set(id, {
      conn,
      status: 'connecting',
      ws: null,
      reconnectTimer: null,
      profiles: [],
      states: new Map(),
      consoles: new Map(),
    });
    this.saveConnections();

    await this.connectRuntime(id);
    const created = this.listConnections().find((c) => c.id === id)!;
    return created;
  }

  removeConnection(connectionId: string): boolean {
    const rt = this.runtimes.get(connectionId);
    if (!rt) return false;
    if (rt.reconnectTimer) clearTimeout(rt.reconnectTimer);
    rt.ws?.close();
    this.runtimes.delete(connectionId);
    this.setPeerToken(connectionId, undefined);
    this.saveConnections();
    this.wsHub.broadcast({ type: 'servers:changed' });
    return true;
  }

  async reconnectConnection(connectionId: string): Promise<void> {
    await this.connectRuntime(connectionId);
  }

  private rewriteAssetName(connectionId: string, assetName?: string): string | undefined {
    if (!assetName) return undefined;
    return `remote__${connectionId}__${assetName}`;
  }

  private transformRemoteProfile(
    rt: ActiveConnectionRuntime,
    raw: ServerProfile & { grantedPermissions?: Permission[]; grantedRole?: ShareRolePreset },
  ): ServerProfile {
    const virtualId = makeVirtualRemoteServerId(rt.conn.id, raw.id);
    return {
      ...raw,
      id: virtualId,
      ui: {
        ...raw.ui,
        iconImage: this.rewriteAssetName(rt.conn.id, raw.ui.iconImage),
        bannerImage: this.rewriteAssetName(rt.conn.id, raw.ui.bannerImage),
      },
      remote: {
        isRemote: true,
        connectionId: rt.conn.id,
        remoteServerId: raw.id,
        hostLabel: rt.conn.hostLabel,
        permissions: raw.grantedPermissions ?? ['server.view'],
        role: raw.grantedRole ?? 'viewer',
      },
    };
  }

  async syncConnectionServers(connectionId: string): Promise<void> {
    const rt = this.runtimes.get(connectionId);
    if (!rt) return;
    const token = this.getPeerToken(connectionId);
    if (!token) {
      rt.status = 'error';
      rt.lastError = 'Missing stored peer token';
      return;
    }

    const res = await pinnedHttpsRequest({
      url: `${rt.conn.endpointUrl}/api/servers`,
      method: 'GET',
      headers: { 'x-msm-peer-token': token },
      expectedFingerprintSha256: rt.conn.certFingerprintSha256,
    });

    if (res.status === 401 || res.status === 403) {
      rt.status = 'revoked';
      rt.lastError = 'Access was revoked by the host.';
      rt.profiles = [];
      rt.states.clear();
      this.wsHub.broadcast({ type: 'servers:changed' });
      return;
    }

    if (res.status < 200 || res.status >= 300) {
      throw new Error(`Remote host returned HTTP ${res.status}`);
    }

    const data = JSON.parse(res.body.toString('utf8')) as {
      profiles: Array<ServerProfile & { grantedPermissions?: Permission[]; grantedRole?: ShareRolePreset }>;
      states: ServerRuntimeState[];
    };

    rt.profiles = data.profiles.map((p) => this.transformRemoteProfile(rt, p));
    rt.states.clear();
    for (const st of data.states) {
      const vid = makeVirtualRemoteServerId(rt.conn.id, st.serverId);
      rt.states.set(vid, { ...st, serverId: vid });
    }
    this.wsHub.broadcast({ type: 'servers:changed' });
  }

  private async connectRuntime(connectionId: string): Promise<void> {
    const rt = this.runtimes.get(connectionId);
    if (!rt) return;
    if (rt.reconnectTimer) {
      clearTimeout(rt.reconnectTimer);
      rt.reconnectTimer = null;
    }
    if (rt.ws) {
      try {
        rt.ws.close();
      } catch {
        // ignore
      }
      rt.ws = null;
    }

    const token = this.getPeerToken(connectionId);
    if (!token) {
      rt.status = 'error';
      rt.lastError = 'Missing credentials';
      return;
    }

    rt.status = 'connecting';
    rt.lastError = undefined;

    try {
      await this.syncConnectionServers(connectionId);
      if ((rt.status as RemoteHostConnection['status']) === 'revoked') return;
    } catch (err) {
      rt.status = 'error';
      rt.lastError = (err as Error).message;
      rt.reconnectTimer = setTimeout(() => void this.connectRuntime(connectionId), 10_000);
      return;
    }

    const wsUrl = `${rt.conn.endpointUrl.replace(/^https:/i, 'wss:').replace(/^http:/i, 'ws:')}/ws`;
    const agent = createPinnedHttpsAgent(rt.conn.certFingerprintSha256);

    const ws = new WebSocket(wsUrl, {
      headers: { 'x-msm-peer-token': token },
      agent,
    });
    rt.ws = ws;

    ws.on('open', () => {
      rt.status = 'connected';
      rt.lastError = undefined;
      this.wsHub.broadcast({ type: 'servers:changed' });
    });

    ws.on('message', (raw) => {
      try {
        const ev = JSON.parse(raw.toString('utf8')) as WsEvent;
        if (ev.type === 'server:state') {
          const vid = makeVirtualRemoteServerId(rt.conn.id, ev.state.serverId);
          const mapped: ServerRuntimeState = { ...ev.state, serverId: vid };
          rt.states.set(vid, mapped);
          this.wsHub.broadcast({ type: 'server:state', state: mapped });
        } else if (ev.type === 'server:console') {
          const vid = makeVirtualRemoteServerId(rt.conn.id, ev.serverId);
          const list = rt.consoles.get(vid) ?? [];
          list.push(ev.line);
          if (list.length > 1000) list.shift();
          rt.consoles.set(vid, list);
          this.wsHub.broadcast({ type: 'server:console', serverId: vid, line: ev.line });
        } else if (ev.type === 'backup:progress') {
          const vid = makeVirtualRemoteServerId(rt.conn.id, ev.progress.serverId);
          this.wsHub.broadcast({
            type: 'backup:progress',
            progress: { ...ev.progress, serverId: vid },
          });
        } else if (ev.type === 'schedule:updated') {
          const vid = makeVirtualRemoteServerId(rt.conn.id, ev.serverId);
          this.wsHub.broadcast({ type: 'schedule:updated', serverId: vid });
        } else if (ev.type === 'servers:changed') {
          void this.syncConnectionServers(connectionId).catch(() => {});
        }
      } catch {
        // ignore malformed frames
      }
    });

    ws.on('close', (code) => {
      if (rt.ws !== ws) return;
      rt.ws = null;
      if (code === 4003 || code === 4001) {
        rt.status = 'revoked';
        rt.lastError = 'Access revoked or token rejected by host.';
        rt.profiles = [];
        rt.states.clear();
        this.wsHub.broadcast({ type: 'servers:changed' });
        return;
      }
      rt.status = 'disconnected';
      rt.reconnectTimer = setTimeout(() => void this.connectRuntime(connectionId), 6000);
    });

    ws.on('error', (err) => {
      rt.lastError = err.message;
    });
  }

  /**
   * Transparently proxies a local daemon request targeting a virtual remote server ID
   * to the remote host over pinned TLS with the stored encrypted peer token.
   */
  async proxyServerRequest(params: {
    connectionId: string;
    remotePathAndQuery: string;
    method: string;
    contentType?: string;
    body?: Buffer;
  }): Promise<ProxyHttpResponse> {
    const rt = this.runtimes.get(params.connectionId);
    if (!rt) throw new Error('Remote connection not found.');
    const token = this.getPeerToken(params.connectionId);
    if (!token) throw new Error('Missing remote peer credentials.');

    const headers: Record<string, string> = {
      'x-msm-peer-token': token,
    };
    if (params.contentType) {
      headers['Content-Type'] = params.contentType;
    }

    return pinnedHttpsRequest({
      url: `${rt.conn.endpointUrl}${params.remotePathAndQuery}`,
      method: params.method,
      headers,
      body: params.body,
      expectedFingerprintSha256: rt.conn.certFingerprintSha256,
      timeoutMs: 60_000,
    });
  }
}
