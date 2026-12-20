import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import type {
  AuthContext,
  PeerServerGrant,
  Permission,
  RemoteAccessMode,
  RemotePeerAccount,
  RemoteShareInvite,
} from '@msm/shared';
import { getDataDir } from '../config/paths.js';
import type { DataStore } from '../config/store.js';
import type { AuditLog } from './auditLog.js';

interface StoredInvite extends RemoteShareInvite {
  secretHash: string;
}

interface StoredPeer extends RemotePeerAccount {
  tokenHash: string;
}

export interface DecodedInvitePayload {
  v: 1;
  mode: RemoteAccessMode;
  endpoint: string;
  fingerprint?: string;
  secret: string;
  hostLabel: string;
  servers: string[];
}

function sha256Hex(input: string): string {
  return crypto.createHash('sha256').update(input, 'utf8').digest('hex');
}

function safeEqualHex(a: string, b: string): boolean {
  if (a.length !== b.length) return false;
  try {
    return crypto.timingSafeEqual(Buffer.from(a, 'hex'), Buffer.from(b, 'hex'));
  } catch {
    return false;
  }
}

function writeJsonAtomic(filePath: string, data: unknown): void {
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  const tmp = `${filePath}.${process.pid}.${Date.now()}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(data, null, 2), { encoding: 'utf8', mode: 0o600 });
  fs.renameSync(tmp, filePath);
}

function readJsonArray<T>(filePath: string): T[] {
  try {
    if (!fs.existsSync(filePath)) return [];
    const parsed = JSON.parse(fs.readFileSync(filePath, 'utf8'));
    return Array.isArray(parsed) ? (parsed as T[]) : [];
  } catch {
    return [];
  }
}

export function encodeInviteCode(payload: DecodedInvitePayload): string {
  const b64 = Buffer.from(JSON.stringify(payload), 'utf8').toString('base64url');
  return `MSM1-${b64}`;
}

export function decodeInviteCode(code: string): DecodedInvitePayload {
  const trimmed = code.trim();
  if (!trimmed.startsWith('MSM1-')) {
    throw new Error('Invalid invite code format. Expected an MSM1-... invite code.');
  }
  const b64 = trimmed.slice(5);
  const parsed = JSON.parse(Buffer.from(b64, 'base64url').toString('utf8')) as Partial<DecodedInvitePayload>;
  if (
    parsed.v !== 1 ||
    !parsed.endpoint ||
    !parsed.secret ||
    (parsed.mode !== 'direct' && parsed.mode !== 'cloudflare-tunnel')
  ) {
    throw new Error('Invite code is malformed or missing required fields.');
  }
  if (parsed.mode === 'direct' && !parsed.fingerprint) {
    throw new Error('Direct invite code is missing its TLS certificate fingerprint.');
  }
  return parsed as DecodedInvitePayload;
}

/**
 * Sanitize permissions so a remote peer can NEVER be granted host-level `admin.settings`.
 */
function sanitizeGrants(grants: PeerServerGrant[]): PeerServerGrant[] {
  return grants
    .filter((g) => g.serverId && g.permissions.length > 0)
    .map((g) => {
      const filtered = g.permissions.filter((p): p is Permission => p !== 'admin.settings');
      if (!filtered.includes('server.view')) filtered.unshift('server.view');
      return {
        serverId: g.serverId,
        role: g.role,
        permissions: Array.from(new Set(filtered)),
      };
    });
}

export class SharingManager {
  private readonly invitesPath: string;
  private readonly peersPath: string;
  private invites: StoredInvite[];
  private peers: StoredPeer[];
  private lastTouchWrite = 0;

  constructor(
    private readonly store: DataStore,
    private readonly auditLog: AuditLog,
  ) {
    const dir = getDataDir();
    this.invitesPath = path.join(dir, 'share-invites.json');
    this.peersPath = path.join(dir, 'share-peers.json');
    this.invites = readJsonArray<StoredInvite>(this.invitesPath);
    this.peers = readJsonArray<StoredPeer>(this.peersPath);
  }

  listInvites(): RemoteShareInvite[] {
    return this.invites
      .map(({ secretHash: _h, ...pub }) => pub)
      .sort((a, b) => new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime());
  }

  listPeers(): RemotePeerAccount[] {
    return this.peers
      .map(({ tokenHash: _h, ...pub }) => pub)
      .sort((a, b) => new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime());
  }

  createInvite(params: {
    label: string;
    grants: PeerServerGrant[];
    expiresInHours: number;
    endpoint: string;
    mode: RemoteAccessMode;
    certFingerprintSha256?: string;
  }): { invite: RemoteShareInvite; inviteCode: string } {
    const cleanGrants = sanitizeGrants(params.grants);
    if (cleanGrants.length === 0) {
      throw new Error('Select at least one server to share.');
    }

    const secret = crypto.randomBytes(32).toString('hex');
    const now = new Date();
    const expiresAt = new Date(
      now.getTime() + Math.max(1, Math.min(168, params.expiresInHours || 24)) * 3600 * 1000,
    );
    const settings = this.store.getSettings();
    const hostLabel = settings.remoteSharing.hostLabel.trim() || 'Shared Host';

    const stored: StoredInvite = {
      id: `inv-${crypto.randomBytes(6).toString('hex')}`,
      label: params.label.trim() || 'Friend',
      hostDisplayName: hostLabel,
      grants: cleanGrants,
      createdAt: now.toISOString(),
      expiresAt: expiresAt.toISOString(),
      secretHash: sha256Hex(secret),
    };

    this.invites.push(stored);
    writeJsonAtomic(this.invitesPath, this.invites);

    const serverNames = cleanGrants
      .map((g) => this.store.getServer(g.serverId)?.name)
      .filter((n): n is string => Boolean(n));

    const inviteCode = encodeInviteCode({
      v: 1,
      mode: params.mode,
      endpoint: params.endpoint,
      fingerprint: params.mode === 'direct' ? params.certFingerprintSha256 : undefined,
      secret,
      hostLabel,
      servers: serverNames,
    });

    this.auditLog.record({
      ip: '127.0.0.1',
      actorType: 'local',
      action: 'share.invite_created',
      detail: `Created one-time invite for "${stored.label}" (${serverNames.join(', ')})`,
      outcome: 'ok',
    });

    const { secretHash: _h, ...pub } = stored;
    return { invite: pub, inviteCode };
  }

  revokeInvite(inviteId: string): boolean {
    const inv = this.invites.find((i) => i.id === inviteId);
    if (!inv) return false;
    inv.revoked = true;
    writeJsonAtomic(this.invitesPath, this.invites);
    this.auditLog.record({
      ip: '127.0.0.1',
      actorType: 'local',
      action: 'share.invite_revoked',
      detail: `Revoked invite "${inv.label}"`,
      outcome: 'ok',
    });
    return true;
  }

  deleteInvite(inviteId: string): boolean {
    const before = this.invites.length;
    this.invites = this.invites.filter((i) => i.id !== inviteId);
    if (this.invites.length === before) return false;
    writeJsonAtomic(this.invitesPath, this.invites);
    return true;
  }

  /**
   * Redeems a one-time invite secret, permanently invalidates the invite,
   * and issues a 256-bit revocable Peer Access Token (stored hashed on host).
   */
  redeemInvite(
    secret: string,
    clientLabel: string | undefined,
    ip: string,
  ): {
    peerId: string;
    peerToken: string;
    peerLabel: string;
    hostLabel: string;
    grants: PeerServerGrant[];
  } {
    const candidateHash = sha256Hex(secret.trim());
    const inv = this.invites.find((i) => safeEqualHex(i.secretHash, candidateHash));
    if (!inv) {
      throw new Error('Invalid invite code.');
    }
    if (inv.revoked) {
      throw new Error('This invite has been revoked by the host.');
    }
    if (inv.redeemedAt) {
      throw new Error('This one-time invite has already been used.');
    }
    if (new Date(inv.expiresAt).getTime() <= Date.now()) {
      throw new Error('This invite has expired. Request a new invite from the host.');
    }

    const peerToken = crypto.randomBytes(32).toString('hex');
    const peerId = `peer-${crypto.randomBytes(6).toString('hex')}`;
    const label = inv.label || clientLabel?.trim() || 'Shared Peer';

    const peer: StoredPeer = {
      id: peerId,
      label,
      grants: sanitizeGrants(inv.grants),
      createdAt: new Date().toISOString(),
      lastSeenAt: new Date().toISOString(),
      lastIp: ip,
      revoked: false,
      tokenHash: sha256Hex(peerToken),
    };

    inv.redeemedAt = peer.createdAt;
    inv.redeemedByPeerId = peerId;

    this.peers.push(peer);
    writeJsonAtomic(this.invitesPath, this.invites);
    writeJsonAtomic(this.peersPath, this.peers);

    this.auditLog.record({
      ip,
      actorType: 'peer',
      actorId: peerId,
      actorLabel: label,
      action: 'share.invite_redeemed',
      detail: `Peer "${label}" linked (${peer.grants.length} server grant(s))`,
      outcome: 'ok',
    });

    return {
      peerId,
      peerToken,
      peerLabel: label,
      hostLabel: inv.hostDisplayName,
      grants: peer.grants,
    };
  }

  authenticatePeerToken(token: string, ip: string): AuthContext | null {
    if (!token || token.length < 32) return null;
    const hash = sha256Hex(token);
    const peer = this.peers.find((p) => !p.revoked && safeEqualHex(p.tokenHash, hash));
    if (!peer) return null;

    peer.lastSeenAt = new Date().toISOString();
    peer.lastIp = ip;
    if (Date.now() - this.lastTouchWrite > 30_000) {
      this.lastTouchWrite = Date.now();
      writeJsonAtomic(this.peersPath, this.peers);
    }

    const unionPerms = Array.from(
      new Set(peer.grants.flatMap((g) => g.permissions)),
    ).filter((p): p is Permission => p !== 'admin.settings');

    return {
      userId: peer.id,
      displayName: peer.label,
      role: 'peer',
      isRemote: true,
      permissions: unionPerms,
      serverGrants: peer.grants,
      remoteIp: ip,
    };
  }

  updatePeerGrants(peerId: string, grants: PeerServerGrant[], label?: string): RemotePeerAccount {
    const peer = this.peers.find((p) => p.id === peerId);
    if (!peer) throw new Error('Peer not found.');
    peer.grants = sanitizeGrants(grants);
    if (label?.trim()) peer.label = label.trim();
    writeJsonAtomic(this.peersPath, this.peers);
    this.auditLog.record({
      ip: '127.0.0.1',
      actorType: 'local',
      action: 'share.peer_updated',
      detail: `Updated permissions for peer "${peer.label}"`,
      outcome: 'ok',
    });
    const { tokenHash: _h, ...pub } = peer;
    return pub;
  }

  revokePeer(peerId: string): boolean {
    const peer = this.peers.find((p) => p.id === peerId);
    if (!peer) return false;
    peer.revoked = true;
    writeJsonAtomic(this.peersPath, this.peers);
    this.auditLog.record({
      ip: '127.0.0.1',
      actorType: 'local',
      action: 'share.peer_revoked',
      detail: `Revoked access for peer "${peer.label}"`,
      outcome: 'ok',
    });
    return true;
  }

  deletePeer(peerId: string): boolean {
    const peer = this.peers.find((p) => p.id === peerId);
    if (!peer) return false;
    this.peers = this.peers.filter((p) => p.id !== peerId);
    writeJsonAtomic(this.peersPath, this.peers);
    this.auditLog.record({
      ip: '127.0.0.1',
      actorType: 'local',
      action: 'share.peer_deleted',
      detail: `Removed peer "${peer.label}"`,
      outcome: 'ok',
    });
    return true;
  }
}
