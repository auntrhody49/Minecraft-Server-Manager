import crypto from 'node:crypto';
import path from 'node:path';

const ALLOWED_GITHUB_HOSTS = new Set([
  'api.github.com',
  'github.com',
  'objects.githubusercontent.com',
  'release-assets.githubusercontent.com',
  'github-releases.githubusercontent.com',
]);

/**
 * Strips leading `v` and any prerelease/build suffix to extract numeric semver core.
 */
export function normalizeVersion(ver: string): string {
  const cleaned = ver.trim().replace(/^v/i, '').split(/[+-]/)[0] || '';
  const match = /^(\d+(?:\.\d+)*)$/.exec(cleaned);
  return match?.[1] || '0.0.0';
}

/**
 * Returns true if the version represents a pre-1.0 development build (`0.x.y`)
 * or carries a SemVer prerelease suffix (e.g. `-alpha.1`, `-beta.2`).
 */
export function isPrereleaseVersion(ver: string): boolean {
  const trimmed = ver.trim().replace(/^v/i, '');
  if (/-[0-9A-Za-z.-]+/.test(trimmed)) return true;
  const major = parseInt(normalizeVersion(trimmed).split('.')[0] || '0', 10);
  return major === 0;
}

export interface GithubReleaseLike {
  tag_name: string;
  draft?: boolean;
  prerelease?: boolean;
  assets: Array<{ name: string }>;
}

/**
 * Picks the highest-version eligible release that contains the required installer asset.
 */
export function pickLatestEligibleRelease<T extends GithubReleaseLike>(
  releases: T[],
  includePrereleases: boolean,
  assetName: string,
): T | null {
  const targetLower = assetName.toLowerCase();
  const eligible = releases.filter((r) => {
    if (!r || r.draft) return false;
    if (!includePrereleases && r.prerelease) return false;
    if (!Array.isArray(r.assets)) return false;
    return r.assets.some((a) => a.name.toLowerCase() === targetLower);
  });

  if (eligible.length === 0) return null;

  eligible.sort((a, b) => compareVersions(b.tag_name, a.tag_name));
  return eligible[0] ?? null;
}

/**
 * Returns >0 if `a` is newer than `b`, <0 if older, 0 if equal.
 */
export function compareVersions(a: string, b: string): number {
  const pa = normalizeVersion(a)
    .split('.')
    .map((n) => parseInt(n, 10) || 0);
  const pb = normalizeVersion(b)
    .split('.')
    .map((n) => parseInt(n, 10) || 0);
  const len = Math.max(pa.length, pb.length, 3);
  for (let i = 0; i < len; i++) {
    const va = pa[i] ?? 0;
    const vb = pb[i] ?? 0;
    if (va > vb) return 1;
    if (va < vb) return -1;
  }
  return 0;
}

/**
 * Validates that a URL is HTTPS (resolving relative redirects safely) and
 * optionally ensures the host belongs to GitHub's official release domains.
 */
export function assertSafeHttpsUrl(
  rawUrl: string,
  baseUrl?: string,
  requireGithubHost = false,
): string {
  let parsed: URL;
  try {
    parsed = baseUrl ? new URL(rawUrl, baseUrl) : new URL(rawUrl);
  } catch {
    throw new Error(`Invalid update URL: ${rawUrl}`);
  }

  if (parsed.protocol !== 'https:') {
    throw new Error(`Blocked non-HTTPS update URL (${parsed.protocol})`);
  }

  const host = parsed.hostname.toLowerCase();
  if (requireGithubHost) {
    const allowed =
      ALLOWED_GITHUB_HOSTS.has(host) || host.endsWith('.githubusercontent.com');
    if (!allowed) {
      throw new Error(`Blocked untrusted update host: ${host}`);
    }
  }

  return parsed.toString();
}

/**
 * Parses a standard sha256sum file (`<64-hex>  <filename>`) for a specific asset.
 */
export function parseChecksumForAsset(checksumsText: string, assetName: string): string | null {
  const lowerAsset = assetName.toLowerCase();
  for (const line of checksumsText.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith('#')) continue;
    const match = /^([0-9a-fA-F]{64})\s+\*?(.+)$/.exec(trimmed);
    if (match?.[1] && match?.[2]) {
      const name = path.basename(match[2].trim()).toLowerCase();
      if (name === lowerAsset) return match[1].toLowerCase();
    }
  }
  return null;
}

/**
 * Constant-time comparison of two 64-character SHA-256 hex strings.
 */
export function verifySha256ConstantTime(actualHex: string, expectedHex: string): boolean {
  if (!/^[0-9a-fA-F]{64}$/.test(actualHex) || !/^[0-9a-fA-F]{64}$/.test(expectedHex)) {
    return false;
  }
  const a = Buffer.from(actualHex.toLowerCase(), 'hex');
  const b = Buffer.from(expectedHex.toLowerCase(), 'hex');
  if (a.length !== b.length) return false;
  return crypto.timingSafeEqual(a, b);
}

/**
 * Validates that a URL is safe to hand to shell.openExternal (http/https only).
 */
export function isSafeExternalUrl(rawUrl: string): boolean {
  try {
    const parsed = new URL(rawUrl);
    return parsed.protocol === 'https:' || parsed.protocol === 'http:';
  } catch {
    return false;
  }
}
