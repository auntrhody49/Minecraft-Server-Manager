import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const nextVersion = process.argv[2]?.trim().replace(/^v/i, '');
if (!nextVersion || !/^\d+\.\d+\.\d+$/.test(nextVersion)) {
  console.error('Usage: node scripts/bump-version.mjs <major.minor.patch>');
  console.error('Example: node scripts/bump-version.mjs 1.1.1');
  process.exit(1);
}

const rootDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

const packageJsonPaths = [
  'package.json',
  'packages/shared/package.json',
  'packages/daemon/package.json',
  'packages/renderer/package.json',
  'packages/electron/package.json',
];

for (const rel of packageJsonPaths) {
  const full = path.join(rootDir, rel);
  const pkg = JSON.parse(fs.readFileSync(full, 'utf8'));
  pkg.version = nextVersion;
  fs.writeFileSync(full, `${JSON.stringify(pkg, null, 2)}\n`, 'utf8');
  console.log(`[bump] ${rel} -> ${nextVersion}`);
}

const textReplacements = [
  {
    rel: 'packages/daemon/src/api/createApp.ts',
    pattern: /version:\s*'\d+\.\d+\.\d+'/g,
    replacement: `version: '${nextVersion}'`,
  },
  {
    rel: 'packages/daemon/src/ws/hub.ts',
    pattern: /daemonVersion:\s*'\d+\.\d+\.\d+'/g,
    replacement: `daemonVersion: '${nextVersion}'`,
  },
  {
    rel: 'packages/renderer/src/components/settings/AppSettingsView.tsx',
    pattern: /Minecraft Server Manager v\d+\.\d+\.\d+/g,
    replacement: `Minecraft Server Manager v${nextVersion}`,
  },
  {
    rel: 'packages/renderer/src/components/settings/AppSettingsView.tsx',
    pattern: /updateStatus\?\.currentVersion \|\| '\d+\.\d+\.\d+'/g,
    replacement: `updateStatus?.currentVersion || '${nextVersion}'`,
  },
];

for (const item of textReplacements) {
  const full = path.join(rootDir, item.rel);
  const raw = fs.readFileSync(full, 'utf8');
  const updated = raw.replace(item.pattern, item.replacement);
  if (raw !== updated) {
    fs.writeFileSync(full, updated, 'utf8');
    console.log(`[bump] ${item.rel} -> ${nextVersion}`);
  }
}

console.log(`\nVersion bumped to v${nextVersion}. Next steps:`);
console.log('  1. pnpm test');
console.log('  2. pnpm dist:win');
console.log(`  3. Publish GitHub Release v${nextVersion} with release/v${nextVersion}/msm-installer.exe and release/v${nextVersion}/SHA256SUMS.txt`);
