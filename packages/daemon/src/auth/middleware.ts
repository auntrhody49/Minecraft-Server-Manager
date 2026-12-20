import crypto from 'node:crypto';
import type { NextFunction, Request, Response } from 'express';
import type { AuthContext, Permission } from '@msm/shared';
import { extractClientIp, type RemoteSecurityGuard } from '../remote/securityGuard.js';
import type { SharingManager } from '../remote/sharingManager.js';

const ALL_PERMISSIONS: Permission[] = [
  'server.view',
  'server.power',
  'server.console',
  'server.config',
  'server.players',
  'server.mods',
  'server.files',
  'server.backups',
  'server.schedules',
  'server.customize',
  'admin.settings',
];

export interface AuthedRequest extends Request {
  auth?: AuthContext;
  isRemoteListener?: boolean;
}

export interface AuthProvider {
  authenticate(req: AuthedRequest): AuthContext | null;
  hasPermission(ctx: AuthContext, permission: Permission, serverId?: string): boolean;
}

function safeEqualString(a: string, b: string): boolean {
  const bufA = Buffer.from(a, 'utf8');
  const bufB = Buffer.from(b, 'utf8');
  if (bufA.length !== bufB.length) return false;
  return crypto.timingSafeEqual(bufA, bufB);
}

/**
 * Supports BOTH:
 * 1. Local owner via `x-msm-token` (STRICTLY rejected on the external remote HTTPS listener!)
 * 2. Remote shared peers via `x-msm-peer-token` (strictly scoped to granted serverIds + permissions)
 */
export class CompositeAuthProvider implements AuthProvider {
  constructor(
    private readonly expectedLocalToken: string,
    private readonly sharingManager: SharingManager,
    private readonly securityGuard: RemoteSecurityGuard,
    private readonly isCloudflareTunnelMode: () => boolean,
  ) {}

  authenticate(req: AuthedRequest): AuthContext | null {
    const isRemoteListener = Boolean(req.isRemoteListener);
    const ip = extractClientIp(req, isRemoteListener && this.isCloudflareTunnelMode());

    // Remote Peer authentication (accepted on external HTTPS listener & local testing)
    const peerHeader = req.header('x-msm-peer-token');
    const peerQuery = typeof req.query.peerToken === 'string' ? req.query.peerToken : undefined;
    const peerToken = peerHeader || peerQuery;

    if (peerToken) {
      const peerCtx = this.sharingManager.authenticatePeerToken(peerToken, ip);
      if (peerCtx) {
        if (isRemoteListener) this.securityGuard.recordAuthSuccess(ip);
        return peerCtx;
      }
      if (isRemoteListener) {
        this.securityGuard.recordAuthFailure(ip, 'Invalid or revoked peer token');
      }
      return null;
    }

    // NEVER allow the local daemon owner token to be accepted over the external remote port!
    if (isRemoteListener) {
      this.securityGuard.recordAuthFailure(ip, 'Missing peer authentication token');
      return null;
    }

    // Local Owner authentication (strictly on 127.0.0.1 local listener)
    const headerToken = req.header('x-msm-token');
    const queryToken = typeof req.query.token === 'string' ? req.query.token : undefined;
    const provided = headerToken || queryToken;

    if (provided && safeEqualString(provided, this.expectedLocalToken)) {
      return {
        userId: 'local-owner',
        displayName: 'Local Owner',
        role: 'owner',
        isRemote: false,
        permissions: ALL_PERMISSIONS,
        remoteIp: ip,
      };
    }

    if (process.env.MSM_ALLOW_LOCAL_NO_TOKEN === '1') {
      const remote = req.socket.remoteAddress || '';
      if (remote === '127.0.0.1' || remote === '::1' || remote === '::ffff:127.0.0.1') {
        return {
          userId: 'local-owner',
          displayName: 'Local Owner',
          role: 'owner',
          isRemote: false,
          permissions: ALL_PERMISSIONS,
          remoteIp: ip,
        };
      }
    }

    return null;
  }

  hasPermission(ctx: AuthContext, permission: Permission, serverId?: string): boolean {
    if (ctx.role === 'owner' && !ctx.isRemote) return true;

    // Remote peers can NEVER access host-level administration
    if (permission === 'admin.settings') return false;

    const grants = ctx.serverGrants ?? [];
    if (serverId) {
      const grant = grants.find((g) => g.serverId === serverId);
      if (!grant) return false;
      return grant.permissions.includes(permission);
    }

    // Non-server-specific endpoint (e.g. GET /api/servers): allow if peer has at least one grant with this permission
    return grants.some((g) => g.permissions.includes(permission));
  }
}

export function createAuthMiddleware(provider: AuthProvider) {
  return (req: AuthedRequest, res: Response, next: NextFunction): void => {
    const ctx = provider.authenticate(req);
    if (!ctx) {
      res.status(401).json({ error: 'Unauthorized: invalid or missing authentication token.' });
      return;
    }
    req.auth = ctx;
    next();
  };
}

export function requirePermission(provider: AuthProvider, permission: Permission) {
  return (req: AuthedRequest, res: Response, next: NextFunction): void => {
    if (!req.auth) {
      res.status(401).json({ error: 'Unauthorized' });
      return;
    }
    const serverId = typeof req.params.id === 'string' ? req.params.id : undefined;
    if (!provider.hasPermission(req.auth, permission, serverId)) {
      res.status(403).json({ error: `Forbidden: requires permission "${permission}".` });
      return;
    }
    next();
  };
}

export function requireLocalOwnerOnly() {
  return (req: AuthedRequest, res: Response, next: NextFunction): void => {
    if (!req.auth || req.auth.isRemote || req.auth.role !== 'owner') {
      res.status(403).json({ error: 'Forbidden: host-only operation.' });
      return;
    }
    next();
  };
}
