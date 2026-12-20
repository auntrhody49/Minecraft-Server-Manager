import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const rootDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const releaseDir = path.join(rootDir, 'release');
const installerName = 'msm-installer.exe';
const installerPath = path.join(releaseDir, installerName);

if (!fs.existsSync(installerPath)) {
  console.error(`[checksums] Not found: ${installerPath}`);
  process.exit(1);
}

const hash = crypto.createHash('sha256');
const buf = fs.readFileSync(installerPath);
hash.update(buf);
const digest = hash.digest('hex').toLowerCase();

const outPath = path.join(releaseDir, 'SHA256SUMS.txt');
fs.writeFileSync(outPath, `${digest}  ${installerName}\n`, 'utf8');

console.log(`[checksums] Wrote ${outPath}`);
console.log(`[checksums] ${digest}  ${installerName}`);
