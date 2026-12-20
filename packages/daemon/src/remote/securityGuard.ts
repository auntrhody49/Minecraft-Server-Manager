import type { NextFunction, Request, Response } from 'express';
import type { BannedIpRecord, RemoteSharingConfig } from '@msm/shared';
import type { AuditLog } from './auditLog.js';

interface FailureTracker {
  timestamps: number[];
  bannedUntil?: number;
  bannedAt?: number;
  reason?: string;
}

interface RateBucket {
  windowStart: number;
  count: number;
}

const FAILURE_WINDOW_MS = 15 * 60 * 1000; // 15-minute failure tracking window

export function extractClientIp(req: Request, trustCloudflareHeader: boolean): string {
  const rawSocket = (req.socket.remoteAddress || 'unknown').replace(/^::ffff:/, '');
  if (
    trustCloudflareHeader &&
    (rawSocket === '127.0.0.1' || rawSocket === '::1') &&
    typeof req.headers['cf-connecting-ip'] === 'string'
  ) {
    return req.headers['cf-connecting-ip'].trim();
  }
  return rawSocket;
}

/**
 * Defense-in-depth security guard for the external Remote Sharing HTTPS listener:
 * - Strict security headers (HSTS, nosniff, X-Frame-Options DENY, no-store)
 * - Optional IP allowlist
 * - Progressive brute-force IP lockout after N failed auth/redeem attempts
 * - Per-IP sliding-window rate limiter
 */
export class RemoteSecurityGuard {
  private readonly failures = new Map<string, FailureTracker>();
  private readonly rateBuckets = new Map<string, RateBucket>();

  constructor(
    private readonly getConfig: () => RemoteSharingConfig,
    private readonly auditLog: AuditLog,
  ) {}

  getBannedIps(): BannedIpRecord[] {
    const now = Date.now();
    const list: BannedIpRecord[] = [];
    for (const [ip, rec] of this.failures.entries()) {
      if (rec.bannedUntil && rec.bannedUntil > now) {
        list.push({
          ip,
          reason: rec.reason || 'Too many failed authentication attempts',
          bannedAt: new Date(rec.bannedAt ?? now).toISOString(),
          expiresAt: new Date(rec.bannedUntil).toISOString(),
          failures: rec.timestamps.length,
        });
      }
    }
    return list;
  }

  isIpAllowed(ip: string): boolean {
    const cfg = this.getConfig();
    const allowlist = cfg.ipAllowlist.map((s) => s.trim()).filter(Boolean);
    if (allowlist.length === 0) return true;
    return allowlist.includes(ip);
  }

  isIpBanned(ip: string): boolean {
    const rec = this.failures.get(ip);
    if (!rec?.bannedUntil) return false;
    if (Date.now() >= rec.bannedUntil) {
      rec.bannedUntil = undefined;
      rec.timestamps = [];
      return false;
    }
    return true;
  }

  unbanIp(ip: string): void {
    this.failures.delete(ip);
    this.auditLog.record({
      ip,
      actorType: 'local',
      action: 'security.unban_ip',
      detail: `Manually unbanned IP ${ip}`,
      outcome: 'ok',
    });
  }

  clearAllBans(): void {
    this.failures.clear();
  }

  recordAuthFailure(ip: string, reason: string): { bannedNow: boolean } {
    const cfg = this.getConfig();
    const now = Date.now();
    const rec = this.failures.get(ip) ?? { timestamps: [] };
    rec.timestamps = rec.timestamps.filter((t) => now - t < FAILURE_WINDOW_MS);
    rec.timestamps.push(now);

    const threshold = Math.max(3, cfg.maxFailedAuthAttempts || 5);
    const lockoutMs = Math.max(1, cfg.lockoutMinutes || 30) * 60 * 1000;

    let bannedNow = false;
    if (rec.timestamps.length >= threshold) {
      rec.bannedAt = now;
      rec.bannedUntil = now + lockoutMs;
      rec.reason = reason;
      bannedNow = true;
      this.auditLog.record({
        ip,
        actorType: 'anonymous',
        action: 'security.ip_banned',
        detail: `Auto-banned for ${cfg.lockoutMinutes}m after ${rec.timestamps.length} failed attempts (${reason})`,
        outcome: 'denied',
      });
    } else {
      this.auditLog.record({
        ip,
        actorType: 'anonymous',
        action: 'auth.failed',
        detail: `${reason} (${rec.timestamps.length}/${threshold})`,
        outcome: 'denied',
      });
    }

    this.failures.set(ip, rec);
    return { bannedNow };
  }

  recordAuthSuccess(ip: string): void {
    const rec = this.failures.get(ip);
    if (rec && !rec.bannedUntil) {
      rec.timestamps = [];
    }
  }

  /**
   * Express middleware applied strictly to the external Remote Sharing HTTPS server.
   */
  middleware() {
    return (req: Request, res: Response, next: NextFunction): void => {
      const cfg = this.getConfig();
      const ip = extractClientIp(req, cfg.mode === 'cloudflare-tunnel');

      // Security headers on every remote response
      res.removeHeader('X-Powered-By');
      res.setHeader('X-Content-Type-Options', 'nosniff');
      res.setHeader('X-Frame-Options', 'DENY');
      res.setHeader('Referrer-Policy', 'no-referrer');
      res.setHeader('Cache-Control', 'no-store');
      res.setHeader('Strict-Transport-Security', 'max-age=31536000');

      // Optional IP allowlist
      const allowlist = cfg.ipAllowlist.map((s) => s.trim()).filter(Boolean);
      if (allowlist.length > 0 && !allowlist.includes(ip)) {
        this.auditLog.record({
          ip,
          actorType: 'anonymous',
          action: 'security.allowlist_blocked',
          detail: `Blocked request from non-allowlisted IP ${ip}`,
          outcome: 'denied',
        });
        res.statusCode = 403;
        res.setHeader('Content-Type', 'application/json');
        res.end(JSON.stringify({ error: 'Access denied.' }));
        return;
      }

      // Check active brute-force ban BEFORE touching auth or payload handlers
      if (this.isIpBanned(ip)) {
        res.statusCode = 429;
        res.setHeader('Content-Type', 'application/json');
        res.end(
          JSON.stringify({
            error: 'Too many failed authentication attempts. Your IP is temporarily locked out.',
          }),
        );
        return;
      }

      // Sliding-window rate limiter per IP
      const now = Date.now();
      const limit = Math.max(20, cfg.rateLimitPerMinute || 120);
      const bucket = this.rateBuckets.get(ip);
      if (!bucket || now - bucket.windowStart > 60_000) {
        this.rateBuckets.set(ip, { windowStart: now, count: 1 });
      } else {
        bucket.count += 1;
        if (bucket.count > limit) {
          res.statusCode = 429;
          res.setHeader('Content-Type', 'application/json');
          res.end(JSON.stringify({ error: 'Rate limit exceeded. Slow down requests.' }));
          return;
        }
      }

      next();
    };
  }
}
