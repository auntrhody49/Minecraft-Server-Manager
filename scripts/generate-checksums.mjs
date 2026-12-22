import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const rootDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const pkg = JSON.parse(fs.readFileSync(path.join(rootDir, 'package.json'), 'utf8'));
const version = String(pkg.version || '').trim().replace(/^v/i, '');
if (!version) {
  console.error('[release] Could not read app version from package.json');
  process.exit(1);
}

const releaseRoot = path.join(rootDir, 'release');
const stagingDir = path.join(releaseRoot, '_staging');
const versionDir = path.join(releaseRoot, `v${version}`);
const installerName = 'msm-installer.exe';

// Prefer electron-builder's isolated staging directory so sibling release/v* folders are never touched
const stagedInstallerPath = path.join(stagingDir, installerName);
const legacyInstallerPath = path.join(releaseRoot, installerName);
const sourceInstallerPath = fs.existsSync(stagedInstallerPath)
  ? stagedInstallerPath
  : legacyInstallerPath;

if (!fs.existsSync(sourceInstallerPath)) {
  console.error(`[checksums] Installer not found at ${stagedInstallerPath} or ${legacyInstallerPath}`);
  process.exit(1);
}

fs.mkdirSync(versionDir, { recursive: true });
const finalInstallerPath = path.join(versionDir, installerName);
fs.copyFileSync(sourceInstallerPath, finalInstallerPath);

const hash = crypto.createHash('sha256');
const buf = fs.readFileSync(finalInstallerPath);
hash.update(buf);
const digest = hash.digest('hex').toLowerCase();

const checksumOutPath = path.join(versionDir, 'SHA256SUMS.txt');
fs.writeFileSync(checksumOutPath, `${digest}  ${installerName}\n`, 'utf8');

// Clean up temporary electron-builder staging folder without touching any release/v* folders
if (fs.existsSync(stagingDir)) {
  fs.rmSync(stagingDir, { recursive: true, force: true });
}

console.log(`[release] Published artifacts into release/v${version}/:`);
console.log(`[release]   ${finalInstallerPath} (${(buf.length / (1024 * 1024)).toFixed(2)} MB)`);
console.log(`[release]   ${checksumOutPath}`);
console.log(`[checksums] ${digest}  ${installerName}`);
