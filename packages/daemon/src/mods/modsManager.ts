import fs from 'node:fs';
import path from 'node:path';
import yaml from 'js-yaml';
import * as TOML from 'smol-toml';
import yauzl from 'yauzl';
import type { ModOrPluginItem, ModsPluginsSummary, ServerLoader } from '@msm/shared';

interface JarMetadata {
  loaderDetected?: ServerLoader;
  id?: string;
  name?: string;
  version?: string;
  description?: string;
  authors?: string[];
}

const TARGET_META_ENTRIES = new Set([
  'fabric.mod.json',
  'meta-inf/neoforge.mods.toml',
  'meta-inf/mods.toml',
  'paper-plugin.yml',
  'plugin.yml',
  'bungee.yml',
]);

function readEntryText(zipfile: yauzl.ZipFile, entry: yauzl.Entry): Promise<string> {
  return new Promise((resolve, reject) => {
    zipfile.openReadStream(entry, (err, stream) => {
      if (err || !stream) return reject(err ?? new Error('Missing stream'));
      const chunks: Buffer[] = [];
      let total = 0;
      stream.on('data', (chunk: Buffer) => {
        total += chunk.length;
        if (total <= 512 * 1024) chunks.push(chunk);
      });
      stream.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
      stream.on('error', reject);
    });
  });
}

function parseJarMetadataFile(entryLower: string, text: string): JarMetadata | null {
  try {
    if (entryLower === 'fabric.mod.json') {
      const json = JSON.parse(text) as {
        id?: string;
        name?: string;
        version?: string;
        description?: string;
        authors?: Array<string | { name?: string }>;
      };
      const authors = Array.isArray(json.authors)
        ? json.authors.map((a) => (typeof a === 'string' ? a : a.name || '')).filter(Boolean)
        : undefined;
      return {
        loaderDetected: 'fabric',
        id: json.id,
        name: json.name || json.id,
        version: json.version,
        description: json.description,
        authors,
      };
    }

    if (entryLower === 'meta-inf/mods.toml' || entryLower === 'meta-inf/neoforge.mods.toml') {
      const parsed = TOML.parse(text) as {
        mods?: Array<{
          modId?: string;
          displayName?: string;
          version?: string;
          description?: string;
          authors?: string;
        }>;
      };
      const first = parsed.mods?.[0];
      if (!first) return null;
      return {
        loaderDetected: entryLower.includes('neoforge') ? 'neoforge' : 'forge',
        id: first.modId,
        name: first.displayName || first.modId,
        version: first.version && first.version !== '${file.jarVersion}' ? first.version : undefined,
        description: first.description?.trim(),
        authors: first.authors ? [first.authors] : undefined,
      };
    }

    if (entryLower === 'paper-plugin.yml' || entryLower === 'plugin.yml' || entryLower === 'bungee.yml') {
      const parsed = yaml.load(text) as {
        name?: string;
        version?: string | number;
        description?: string;
        author?: string;
        authors?: string[];
      };
      if (!parsed || typeof parsed !== 'object') return null;
      const authors = parsed.authors ?? (parsed.author ? [parsed.author] : undefined);
      return {
        loaderDetected: entryLower === 'paper-plugin.yml' ? 'paper' : 'spigot',
        id: parsed.name?.toLowerCase(),
        name: parsed.name,
        version: parsed.version !== undefined ? String(parsed.version) : undefined,
        description: parsed.description,
        authors,
      };
    }
  } catch {
    // Malformed mod/plugin metadata is common in some jars; gracefully fall back to filename
  }
  return null;
}

function inspectJarMetadata(jarPath: string): Promise<JarMetadata> {
  return new Promise((resolve) => {
    yauzl.open(jarPath, { lazyEntries: true, autoClose: true }, (err, zipfile) => {
      if (err || !zipfile) {
        resolve({});
        return;
      }

      let found: JarMetadata | null = null;
      zipfile.readEntry();

      zipfile.on('entry', (entry: yauzl.Entry) => {
        const lower = entry.fileName.toLowerCase();
        if (!found && TARGET_META_ENTRIES.has(lower)) {
          readEntryText(zipfile, entry)
            .then((text) => {
              const parsed = parseJarMetadataFile(lower, text);
              if (parsed) {
                found = parsed;
                zipfile.close();
                resolve(found);
                return;
              }
              zipfile.readEntry();
            })
            .catch(() => zipfile.readEntry());
        } else {
          zipfile.readEntry();
        }
      });

      zipfile.on('end', () => {
        if (!found) resolve({});
      });

      zipfile.on('error', () => {
        if (!found) resolve({});
      });
    });
  });
}

export function getPrimaryEcosystem(loader: ServerLoader): 'mods' | 'plugins' | 'none' {
  if (loader === 'paper' || loader === 'purpur' || loader === 'spigot') {
    return 'plugins';
  }
  if (loader === 'fabric' || loader === 'forge' || loader === 'neoforge') {
    return 'mods';
  }
  return 'none';
}

function inspectJarFolderStats(dirPath: string): { exists: boolean; count: number } {
  try {
    if (!fs.existsSync(dirPath) || !fs.statSync(dirPath).isDirectory()) {
      return { exists: false, count: 0 };
    }
    const entries = fs.readdirSync(dirPath, { withFileTypes: true });
    let count = 0;
    for (const entry of entries) {
      if (entry.isFile() && (/\.jar$/i.test(entry.name) || /\.jar\.disabled$/i.test(entry.name))) {
        count++;
      }
    }
    return { exists: true, count };
  } catch {
    return { exists: false, count: 0 };
  }
}

/**
 * Inspects native `mods/` and `plugins/` presence without modifying folders,
 * detecting whether the server also has an inactive folder from previous software
 * (e.g. a Fabric server that still has a leftover `plugins/` directory from Paper).
 */
export function getModsPluginsSummary(serverRoot: string, loader: ServerLoader): ModsPluginsSummary {
  const root = path.resolve(serverRoot);
  const primaryKind = getPrimaryEcosystem(loader);
  const secondaryKind: 'mods' | 'plugins' | null =
    primaryKind === 'mods' ? 'plugins' : primaryKind === 'plugins' ? 'mods' : null;

  const modsStats = inspectJarFolderStats(path.join(root, 'mods'));
  const pluginsStats = inspectJarFolderStats(path.join(root, 'plugins'));

  const hasInactiveOppositeFolder =
    primaryKind === 'mods'
      ? pluginsStats.exists
      : primaryKind === 'plugins'
        ? modsStats.exists
        : false;

  return {
    primaryKind,
    secondaryKind,
    modsDirExists: modsStats.exists,
    pluginsDirExists: pluginsStats.exists,
    modsCount: modsStats.count,
    pluginsCount: pluginsStats.count,
    hasInactiveOppositeFolder,
  };
}

function getTargetFolderName(loader: ServerLoader, overrideKind?: 'mods' | 'plugins'): { folder: 'mods' | 'plugins'; kind: 'mod' | 'plugin' } {
  if (overrideKind === 'plugins') return { folder: 'plugins', kind: 'plugin' };
  if (overrideKind === 'mods') return { folder: 'mods', kind: 'mod' };
  if (loader === 'paper' || loader === 'purpur' || loader === 'spigot') {
    return { folder: 'plugins', kind: 'plugin' };
  }
  return { folder: 'mods', kind: 'mod' };
}

/**
 * Lists mods or plugins directly from the loader's native `mods/` or `plugins/`
 * folder without ever relocating or restructuring directories.
 */
export async function listModsOrPlugins(
  serverRoot: string,
  loader: ServerLoader,
  overrideKind?: 'mods' | 'plugins',
): Promise<{
  folder: string;
  fullFolderPath: string;
  items: ModOrPluginItem[];
  summary: ModsPluginsSummary;
}> {
  const summary = getModsPluginsSummary(serverRoot, loader);
  const { folder, kind } = getTargetFolderName(loader, overrideKind);
  const targetDir = path.join(path.resolve(serverRoot), folder);
  if (!fs.existsSync(targetDir)) {
    return { folder, fullFolderPath: targetDir, items: [], summary };
  }

  const entries = fs.readdirSync(targetDir, { withFileTypes: true });
  const jarFiles = entries.filter(
    (e) => e.isFile() && (/\.jar$/i.test(e.name) || /\.jar\.disabled$/i.test(e.name)),
  );

  // Inspect jars with bounded concurrency so large modpacks load rapidly
  const items: ModOrPluginItem[] = [];
  const concurrency = 16;
  for (let i = 0; i < jarFiles.length; i += concurrency) {
    const batch = jarFiles.slice(i, i + concurrency);
    const batchResults = await Promise.all(
      batch.map(async (entry) => {
        const fullPath = path.join(targetDir, entry.name);
        const stat = fs.statSync(fullPath);
        const enabled = /\.jar$/i.test(entry.name);
        const meta = await inspectJarMetadata(fullPath);
        const fallbackName = entry.name.replace(/\.jar(\.disabled)?$/i, '');

        return {
          fileName: entry.name,
          filePath: fullPath,
          enabled,
          sizeBytes: stat.size,
          modifiedAt: stat.mtime.toISOString(),
          kind,
          loaderDetected: meta.loaderDetected,
          id: meta.id,
          name: meta.name || fallbackName,
          version: meta.version,
          description: meta.description,
          authors: meta.authors,
        } satisfies ModOrPluginItem;
      }),
    );
    items.push(...batchResults);
  }

  items.sort((a, b) => a.name.localeCompare(b.name, undefined, { sensitivity: 'base' }));
  return { folder, fullFolderPath: targetDir, items, summary };
}

/**
 * Safely enables or disables a mod/plugin in place by toggling `.jar` <-> `.jar.disabled`.
 */
export function toggleModOrPlugin(
  serverRoot: string,
  loader: ServerLoader,
  fileName: string,
  overrideKind?: 'mods' | 'plugins',
): { fileName: string; enabled: boolean } {
  const safeName = path.basename(fileName);
  const { folder } = getTargetFolderName(loader, overrideKind);
  const dir = path.join(path.resolve(serverRoot), folder);
  const currentPath = path.join(dir, safeName);

  if (!fs.existsSync(currentPath)) {
    throw new Error(`File not found in ${folder}/: ${safeName}`);
  }

  let nextName: string;
  let nextEnabled: boolean;
  if (/\.jar\.disabled$/i.test(safeName)) {
    nextName = safeName.replace(/\.disabled$/i, '');
    nextEnabled = true;
  } else if (/\.jar$/i.test(safeName)) {
    nextName = `${safeName}.disabled`;
    nextEnabled = false;
  } else {
    throw new Error('Only .jar and .jar.disabled files can be toggled.');
  }

  const nextPath = path.join(dir, nextName);
  if (fs.existsSync(nextPath)) {
    throw new Error(`Target filename already exists: ${nextName}`);
  }

  fs.renameSync(currentPath, nextPath);
  return { fileName: nextName, enabled: nextEnabled };
}

export function deleteModOrPlugin(
  serverRoot: string,
  loader: ServerLoader,
  fileName: string,
  overrideKind?: 'mods' | 'plugins',
): void {
  const safeName = path.basename(fileName);
  if (!/\.jar(\.disabled)?$/i.test(safeName)) {
    throw new Error('Only .jar or .jar.disabled files can be deleted from Mods/Plugins.');
  }
  const { folder } = getTargetFolderName(loader, overrideKind);
  const fullPath = path.join(path.resolve(serverRoot), folder, safeName);
  if (!fs.existsSync(fullPath)) {
    throw new Error(`File not found: ${safeName}`);
  }
  fs.unlinkSync(fullPath);
}

export function getModsOrPluginsDir(
  serverRoot: string,
  loader: ServerLoader,
  overrideKind?: 'mods' | 'plugins',
): string {
  const { folder } = getTargetFolderName(loader, overrideKind);
  const dir = path.join(path.resolve(serverRoot), folder);
  fs.mkdirSync(dir, { recursive: true });
  return dir;
}
