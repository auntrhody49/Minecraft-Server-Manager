import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const rootDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const electronDir = path.join(rootDir, 'packages', 'electron');
const resourcesDir = path.join(electronDir, 'resources');

console.log('[release] 1. Generating multi-resolution Windows icon.ico...');
execFileSync(
  'powershell.exe',
  ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', path.join(rootDir, 'scripts', 'generate-ico.ps1')],
  { cwd: rootDir, stdio: 'inherit' },
);

console.log('[release] 2. Bundling self-contained daemon.cjs with esbuild...');
fs.rmSync(resourcesDir, { recursive: true, force: true });
fs.mkdirSync(resourcesDir, { recursive: true });

const esbuildBin = path.join(
  rootDir,
  'packages',
  'daemon',
  'node_modules',
  '.bin',
  process.platform === 'win32' ? 'esbuild.cmd' : 'esbuild',
);

execFileSync(
  process.platform === 'win32' ? 'cmd.exe' : esbuildBin,
  process.platform === 'win32'
    ? [
        '/c',
        esbuildBin,
        path.join(rootDir, 'packages', 'daemon', 'src', 'index.ts'),
        '--bundle',
        '--platform=node',
        '--target=node22',
        '--format=cjs',
        `--outfile=${path.join(resourcesDir, 'daemon.cjs')}`,
      ]
    : [
        path.join(rootDir, 'packages', 'daemon', 'src', 'index.ts'),
        '--bundle',
        '--platform=node',
        '--target=node22',
        '--format=cjs',
        `--outfile=${path.join(resourcesDir, 'daemon.cjs')}`,
      ],
  { cwd: rootDir, stdio: 'inherit' },
);

console.log('[release] 3. Staging renderer dist, scripts, and MIT LICENSE (zero personal data)...');
fs.cpSync(
  path.join(rootDir, 'packages', 'renderer', 'dist'),
  path.join(resourcesDir, 'renderer'),
  { recursive: true },
);

const scriptsDest = path.join(resourcesDir, 'scripts');
fs.mkdirSync(scriptsDest, { recursive: true });
fs.copyFileSync(
  path.join(rootDir, 'scripts', 'install-boot-service.ps1'),
  path.join(scriptsDest, 'install-boot-service.ps1'),
);
fs.copyFileSync(
  path.join(rootDir, 'scripts', 'uninstall-boot-service.ps1'),
  path.join(scriptsDest, 'uninstall-boot-service.ps1'),
);
fs.copyFileSync(path.join(rootDir, 'LICENSE'), path.join(resourcesDir, 'LICENSE'));

const stat = fs.statSync(path.join(resourcesDir, 'daemon.cjs'));
console.log(`[release] Staged daemon.cjs (${(stat.size / (1024 * 1024)).toFixed(2)} MB) and assets successfully.`);
