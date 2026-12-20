import fs from 'node:fs';
import path from 'node:path';
import type { FileEntry } from '@msm/shared';

const TEXT_EXTENSIONS = new Set([
  '.properties',
  '.yml',
  '.yaml',
  '.toml',
  '.json',
  '.json5',
  '.txt',
  '.log',
  '.cfg',
  '.conf',
  '.ini',
  '.bat',
  '.cmd',
  '.ps1',
  '.sh',
  '.md',
  '.js',
  '.ts',
  '.mcmeta',
  '.snbt',
  '.csv',
  '.xml',
]);

const MAX_READ_BYTES = 5 * 1024 * 1024; // 5 MB safety limit for in-app text preview/editor

function isSubPathOrSame(childPath: string, parentPath: string): boolean {
  const child = path.resolve(childPath).toLowerCase();
  const parent = path.resolve(parentPath).toLowerCase();
  const parentWithSep = parent.endsWith(path.sep) ? parent : `${parent}${path.sep}`;
  return child === parent || child.startsWith(parentWithSep);
}

/**
 * Guarantees a relative path stays strictly inside `serverRoot`
 * (prevents both lexical `..` traversal AND NTFS junction / symlink escapes).
 */
export function resolveSafeServerPath(serverRoot: string, relativePath = ''): string {
  const rootAbs = path.resolve(serverRoot);
  const cleaned = relativePath.replace(/^[/\\]+/, '');
  const resolved = path.resolve(rootAbs, cleaned);

  if (!isSubPathOrSame(resolved, rootAbs)) {
    throw new Error('Access denied: path escapes server directory.');
  }

  if (fs.existsSync(rootAbs)) {
    const realRoot = fs.realpathSync(rootAbs);
    let probe = resolved;
    while (!fs.existsSync(probe)) {
      const parent = path.dirname(probe);
      if (parent === probe) break;
      probe = parent;
    }
    if (fs.existsSync(probe)) {
      const realProbe = fs.realpathSync(probe);
      if (!isSubPathOrSame(realProbe, realRoot)) {
        throw new Error('Access denied: symlink or junction escapes server directory.');
      }
    }
  }

  return resolved;
}

export function listServerDirectory(serverRoot: string, relativePath = ''): FileEntry[] {
  const targetDir = resolveSafeServerPath(serverRoot, relativePath);
  if (!fs.existsSync(targetDir) || !fs.statSync(targetDir).isDirectory()) {
    throw new Error(`Directory not found: ${relativePath || '/'}`);
  }

  const rootAbs = path.resolve(serverRoot);
  const entries = fs.readdirSync(targetDir, { withFileTypes: true });
  const results: FileEntry[] = [];

  for (const entry of entries) {
    const fullPath = path.join(targetDir, entry.name);
    try {
      const stat = fs.statSync(fullPath);
      const rel = path.relative(rootAbs, fullPath).replace(/\\/g, '/');
      const ext = entry.isDirectory() ? '' : path.extname(entry.name).toLowerCase();
      results.push({
        name: entry.name,
        relativePath: rel,
        fullPath,
        isDirectory: entry.isDirectory(),
        sizeBytes: entry.isDirectory() ? 0 : stat.size,
        modifiedAt: stat.mtime.toISOString(),
        extension: ext,
        isTextLike: !entry.isDirectory() && (TEXT_EXTENSIONS.has(ext) || entry.name.toLowerCase() === 'readme'),
      });
    } catch {
      // Skip locked or unreadable entries gracefully
    }
  }

  // Folders first, then alphabetical
  results.sort((a, b) => {
    if (a.isDirectory !== b.isDirectory) return a.isDirectory ? -1 : 1;
    return a.name.localeCompare(b.name, undefined, { sensitivity: 'base' });
  });

  return results;
}

export function readServerTextFile(serverRoot: string, relativePath: string): { content: string; sizeBytes: number; fullPath: string } {
  const fullPath = resolveSafeServerPath(serverRoot, relativePath);
  if (!fs.existsSync(fullPath)) {
    throw new Error(`File not found: ${relativePath}`);
  }
  const stat = fs.statSync(fullPath);
  if (stat.isDirectory()) {
    throw new Error('Cannot read a directory as text.');
  }
  if (stat.size > MAX_READ_BYTES) {
    throw new Error(
      `File is ${(stat.size / (1024 * 1024)).toFixed(1)} MB (exceeds 5 MB in-app limit). Use "Open in Notepad++" instead.`,
    );
  }
  const content = fs.readFileSync(fullPath, 'utf8');
  return { content, sizeBytes: stat.size, fullPath };
}

export function writeServerTextFile(serverRoot: string, relativePath: string, content: string): { fullPath: string; sizeBytes: number } {
  const fullPath = resolveSafeServerPath(serverRoot, relativePath);
  fs.mkdirSync(path.dirname(fullPath), { recursive: true });
  const tmpPath = `${fullPath}.msm.${process.pid}.tmp`;
  fs.writeFileSync(tmpPath, content, 'utf8');
  fs.renameSync(tmpPath, fullPath);
  const stat = fs.statSync(fullPath);
  return { fullPath, sizeBytes: stat.size };
}

export function createServerDirectory(serverRoot: string, relativePath: string): void {
  const fullPath = resolveSafeServerPath(serverRoot, relativePath);
  fs.mkdirSync(fullPath, { recursive: true });
}

export function renameServerPath(serverRoot: string, oldRelPath: string, newRelPath: string): void {
  const oldAbs = resolveSafeServerPath(serverRoot, oldRelPath);
  const newAbs = resolveSafeServerPath(serverRoot, newRelPath);
  const rootAbs = path.resolve(serverRoot);
  if (oldAbs.toLowerCase() === rootAbs.toLowerCase()) {
    throw new Error('Cannot rename the server root directory.');
  }
  if (!fs.existsSync(oldAbs)) {
    throw new Error(`Path not found: ${oldRelPath}`);
  }
  if (fs.existsSync(newAbs)) {
    throw new Error(`Destination already exists: ${newRelPath}`);
  }
  fs.renameSync(oldAbs, newAbs);
}

export function deleteServerPath(serverRoot: string, relativePath: string): void {
  const target = resolveSafeServerPath(serverRoot, relativePath);
  const rootAbs = path.resolve(serverRoot);
  if (target.toLowerCase() === rootAbs.toLowerCase()) {
    throw new Error('Refusing to delete server root directory.');
  }
  if (!fs.existsSync(target)) {
    throw new Error(`Path not found: ${relativePath}`);
  }
  fs.rmSync(target, { recursive: true, force: false });
}
