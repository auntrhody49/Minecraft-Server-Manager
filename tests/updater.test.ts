import { describe, expect, it } from 'vitest';
import {
  assertSafeHttpsUrl,
  compareVersions,
  isPrereleaseVersion,
  isSafeExternalUrl,
  normalizeVersion,
  parseChecksumForAsset,
  pickLatestEligibleRelease,
  verifySha256ConstantTime,
} from '../packages/electron/src/updaterUtils';

describe('GitHub Auto-Updater security & parsing utilities', () => {
  it('normalizes and compares semantic versions accurately', () => {
    expect(normalizeVersion('v1.2.0')).toBe('1.2.0');
    expect(normalizeVersion('1.2.3-beta.1')).toBe('1.2.3');
    expect(normalizeVersion('invalid')).toBe('0.0.0');

    expect(compareVersions('v1.2.0', '1.1.0')).toBeGreaterThan(0);
    expect(compareVersions('1.1.10', '1.1.2')).toBeGreaterThan(0);
    expect(compareVersions('1.1.0', 'v1.1.0')).toBe(0);
    expect(compareVersions('1.0.9', '1.1.0')).toBeLessThan(0);

    expect(isPrereleaseVersion('0.1.0')).toBe(true);
    expect(isPrereleaseVersion('v0.2.3')).toBe(true);
    expect(isPrereleaseVersion('1.0.0-beta.1')).toBe(true);
    expect(isPrereleaseVersion('1.0.0')).toBe(false);
    expect(isPrereleaseVersion('v2.1.0')).toBe(false);
  });

  it('selects latest eligible release respecting prerelease channel and required installer asset', () => {
    const releases = [
      {
        tag_name: 'v0.3.0',
        draft: true,
        prerelease: true,
        assets: [{ name: 'msm-installer.exe' }],
      },
      {
        tag_name: 'v0.2.0',
        draft: false,
        prerelease: true,
        assets: [{ name: 'msm-installer.exe' }, { name: 'SHA256SUMS.txt' }],
      },
      {
        tag_name: 'v0.1.5',
        draft: false,
        prerelease: true,
        assets: [{ name: 'only-notes.txt' }],
      },
      {
        tag_name: 'v0.1.0',
        draft: false,
        prerelease: false,
        assets: [{ name: 'msm-installer.exe' }],
      },
    ];

    // Pre-release channel enabled picks v0.2.0 (skipping draft v0.3.0)
    expect(pickLatestEligibleRelease(releases, true, 'msm-installer.exe')?.tag_name).toBe('v0.2.0');
    // Stable-only channel skips prereleases and picks v0.1.0
    expect(pickLatestEligibleRelease(releases, false, 'msm-installer.exe')?.tag_name).toBe('v0.1.0');
    // Missing asset returns null
    expect(pickLatestEligibleRelease(releases, true, 'nonexistent.exe')).toBeNull();
  });

  it('parses SHA256SUMS.txt safely and ignores comments or unrelated assets', () => {
    const validHash = 'a'.repeat(64);
    const otherHash = 'b'.repeat(64);
    const text = [
      '# Checksums',
      `${otherHash}  other-file.zip`,
      `${validHash}  *release/msm-installer.exe`,
    ].join('\r\n');

    expect(parseChecksumForAsset(text, 'msm-installer.exe')).toBe(validHash);
    expect(parseChecksumForAsset(text, 'missing.exe')).toBeNull();
    expect(parseChecksumForAsset('not-a-hash  msm-installer.exe', 'msm-installer.exe')).toBeNull();
  });

  it('compares SHA-256 hashes in constant time and rejects malformed digests', () => {
    const h1 = '0123456789abcdef'.repeat(4);
    const h2 = '0123456789ABCDEF'.repeat(4);
    const h3 = 'fedcba9876543210'.repeat(4);

    expect(verifySha256ConstantTime(h1, h2)).toBe(true);
    expect(verifySha256ConstantTime(h1, h3)).toBe(false);
    expect(verifySha256ConstantTime('short', h1)).toBe(false);
  });

  it('enforces HTTPS-only and GitHub host allowlisting on redirects and downloads', () => {
    expect(
      assertSafeHttpsUrl('https://api.github.com/repos/auntrhody49/Minecraft-Server-Manager/releases/latest', undefined, true),
    ).toContain('https://api.github.com/');

    expect(
      assertSafeHttpsUrl(
        'https://objects.githubusercontent.com/github-production-release-asset-123/msm-installer.exe',
        undefined,
        true,
      ),
    ).toContain('objects.githubusercontent.com');

    // Relative redirect stays on HTTPS GitHub host
    expect(
      assertSafeHttpsUrl('/download/v1.2.0/msm-installer.exe', 'https://github.com/auntrhody49/Minecraft-Server-Manager', true),
    ).toBe('https://github.com/download/v1.2.0/msm-installer.exe');

    // Blocks HTTP downgrade
    expect(() =>
      assertSafeHttpsUrl('http://github.com/auntrhody49/Minecraft-Server-Manager', undefined, true),
    ).toThrow(/non-HTTPS/i);

    // Blocks untrusted redirect domain
    expect(() =>
      assertSafeHttpsUrl('https://evil.example.com/msm-installer.exe', 'https://github.com/', true),
    ).toThrow(/untrusted update host/i);
  });

  it('restricts external shell URLs to http and https only', () => {
    expect(isSafeExternalUrl('https://github.com/auntrhody49/Minecraft-Server-Manager')).toBe(true);
    expect(isSafeExternalUrl('http://127.0.0.1:47821')).toBe(true);
    expect(isSafeExternalUrl('file:///C:/Windows/System32/cmd.exe')).toBe(false);
    expect(isSafeExternalUrl('javascript:alert(1)')).toBe(false);
  });
});
