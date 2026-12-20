import fs from 'node:fs';
import path from 'node:path';
import yaml from 'js-yaml';
import * as TOML from 'smol-toml';
import type { ConfigFileEntry } from '@msm/shared';
import { resolveSafeServerPath } from '../files/fileManager.js';
import {
  readServerPropertiesFile,
  serializeServerProperties,
} from './propertiesParser.js';

const ROOT_CONFIG_FILES = [
  'server.properties',
  'user_jvm_args.txt',
  'eula.txt',
  'bukkit.yml',
  'spigot.yml',
  'purpur.yml',
  'commands.yml',
  'help.yml',
  'permissions.yml',
  'fabric-server-launcher.properties',
];

const CONFIG_EXT_TO_FORMAT: Record<string, ConfigFileEntry['format']> = {
  '.properties': 'properties',
  '.yml': 'yaml',
  '.yaml': 'yaml',
  '.toml': 'toml',
  '.json': 'json',
  '.json5': 'text',
  '.cfg': 'text',
  '.conf': 'text',
  '.txt': 'text',
};

function scanConfigTree(
  serverRoot: string,
  startDir: string,
  group: ConfigFileEntry['group'],
  maxDepth: number,
  results: ConfigFileEntry[],
): void {
  if (!fs.existsSync(startDir)) return;
  const rootAbs = path.resolve(serverRoot);

  const walk = (dir: string, depth: number) => {
    if (depth > maxDepth) return;
    let entries: fs.Dirent[];
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }

    for (const entry of entries) {
      const fullPath = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        walk(fullPath, depth + 1);
      } else if (entry.isFile()) {
        const ext = path.extname(entry.name).toLowerCase();
        const format = CONFIG_EXT_TO_FORMAT[ext];
        if (!format) continue;
        try {
          const stat = fs.statSync(fullPath);
          if (stat.size > 2 * 1024 * 1024) continue; // Skip giant data dumps
          results.push({
            relativePath: path.relative(rootAbs, fullPath).replace(/\\/g, '/'),
            fullPath,
            group,
            format,
            sizeBytes: stat.size,
            modifiedAt: stat.mtime.toISOString(),
          });
        } catch {
          // ignore
        }
      }
    }
  };

  walk(startDir, 0);
}

/**
 * Discovers all relevant server config files respecting each loader's native
 * directory layout: root files, `config/`, Forge/NeoForge `<world>/serverconfig/`,
 * `defaultconfigs/`, and Paper/Spigot `plugins/<Name>/*.yml`.
 */
export function listServerConfigFiles(serverRoot: string): ConfigFileEntry[] {
  const rootAbs = path.resolve(serverRoot);
  const results: ConfigFileEntry[] = [];

  for (const name of ROOT_CONFIG_FILES) {
    const full = path.join(rootAbs, name);
    if (fs.existsSync(full) && fs.statSync(full).isFile()) {
      const stat = fs.statSync(full);
      const ext = path.extname(name).toLowerCase();
      results.push({
        relativePath: name,
        fullPath: full,
        group: 'root',
        format: CONFIG_EXT_TO_FORMAT[ext] ?? 'text',
        sizeBytes: stat.size,
        modifiedAt: stat.mtime.toISOString(),
      });
    }
  }

  scanConfigTree(rootAbs, path.join(rootAbs, 'config'), 'config', 4, results);

  // Forge / NeoForge per-world serverconfig/
  const props = readServerPropertiesFile(path.join(rootAbs, 'server.properties')).entries;
  const levelName = props['level-name'] || 'world';
  scanConfigTree(rootAbs, path.join(rootAbs, levelName, 'serverconfig'), 'serverconfig', 3, results);
  scanConfigTree(rootAbs, path.join(rootAbs, 'defaultconfigs'), 'defaultconfigs', 3, results);

  // Paper / Spigot / Purpur plugin configs (inside plugins/<PluginName>/)
  const pluginsDir = path.join(rootAbs, 'plugins');
  if (fs.existsSync(pluginsDir)) {
    try {
      const subdirs = fs.readdirSync(pluginsDir, { withFileTypes: true }).filter((d) => d.isDirectory());
      for (const sub of subdirs) {
        scanConfigTree(rootAbs, path.join(pluginsDir, sub.name), 'plugins', 2, results);
      }
    } catch {
      // ignore
    }
  }

  return results;
}

export function getServerProperties(serverRoot: string): {
  entries: Record<string, string>;
  raw: string;
  fullPath: string;
} {
  const fullPath = path.join(path.resolve(serverRoot), 'server.properties');
  const parsed = readServerPropertiesFile(fullPath);
  return { ...parsed, fullPath };
}

export function updateServerProperties(
  serverRoot: string,
  updates: Record<string, string>,
): { entries: Record<string, string>; raw: string } {
  const fullPath = path.join(path.resolve(serverRoot), 'server.properties');
  const originalRaw = fs.existsSync(fullPath) ? fs.readFileSync(fullPath, 'utf8') : '';
  const serialized = serializeServerProperties(originalRaw, updates);

  const tmpPath = `${fullPath}.msm.${process.pid}.tmp`;
  fs.writeFileSync(tmpPath, serialized, 'utf8');
  fs.renameSync(tmpPath, fullPath);

  return readServerPropertiesFile(fullPath);
}

export function readStructuredConfigFile(
  serverRoot: string,
  relativePath: string,
): {
  relativePath: string;
  fullPath: string;
  format: ConfigFileEntry['format'];
  raw: string;
  parsed: unknown | null;
  parseError?: string;
} {
  const fullPath = resolveSafeServerPath(serverRoot, relativePath);
  if (!fs.existsSync(fullPath)) {
    throw new Error(`Config file not found: ${relativePath}`);
  }
  const raw = fs.readFileSync(fullPath, 'utf8');
  const ext = path.extname(fullPath).toLowerCase();
  const format = CONFIG_EXT_TO_FORMAT[ext] ?? 'text';

  let parsed: unknown | null = null;
  let parseError: string | undefined;

  try {
    if (format === 'yaml') {
      parsed = yaml.load(raw);
    } else if (format === 'toml') {
      parsed = TOML.parse(raw);
    } else if (format === 'json') {
      parsed = JSON.parse(raw);
    } else if (format === 'properties') {
      parsed = readServerPropertiesFile(fullPath).entries;
    }
  } catch (err) {
    parseError = (err as Error).message;
  }

  return { relativePath, fullPath, format, raw, parsed, parseError };
}

export function saveStructuredConfigFile(
  serverRoot: string,
  relativePath: string,
  payload: { raw?: string; parsed?: unknown },
): { raw: string; parsed: unknown | null } {
  const fullPath = resolveSafeServerPath(serverRoot, relativePath);
  const ext = path.extname(fullPath).toLowerCase();
  const format = CONFIG_EXT_TO_FORMAT[ext] ?? 'text';

  let outRaw: string;
  if (typeof payload.raw === 'string') {
    outRaw = payload.raw;
  } else if (payload.parsed !== undefined) {
    if (format === 'yaml') {
      outRaw = yaml.dump(payload.parsed, { indent: 2, lineWidth: 120, noRefs: true });
    } else if (format === 'toml') {
      outRaw = TOML.stringify(payload.parsed as Record<string, unknown>);
    } else if (format === 'json') {
      outRaw = `${JSON.stringify(payload.parsed, null, 2)}\n`;
    } else if (format === 'properties') {
      const existing = fs.existsSync(fullPath) ? fs.readFileSync(fullPath, 'utf8') : '';
      outRaw = serializeServerProperties(existing, payload.parsed as Record<string, string>);
    } else {
      throw new Error(`Structured save not supported for format: ${format}`);
    }
  } else {
    throw new Error('Either raw or parsed payload must be provided.');
  }

  const tmpPath = `${fullPath}.msm.${process.pid}.tmp`;
  fs.writeFileSync(tmpPath, outRaw, 'utf8');
  fs.renameSync(tmpPath, fullPath);

  const reread = readStructuredConfigFile(serverRoot, relativePath);
  return { raw: reread.raw, parsed: reread.parsed };
}
