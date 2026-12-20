import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import type { PlayerListsData } from '@msm/shared';

function readJsonArray<T>(filePath: string): T[] {
  try {
    if (!fs.existsSync(filePath)) return [];
    const parsed = JSON.parse(fs.readFileSync(filePath, 'utf8'));
    return Array.isArray(parsed) ? (parsed as T[]) : [];
  } catch {
    return [];
  }
}

function writeJsonArrayAtomic(filePath: string, data: unknown[]): void {
  const tmpPath = `${filePath}.msm.${process.pid}.tmp`;
  fs.writeFileSync(tmpPath, `${JSON.stringify(data, null, 2)}\n`, 'utf8');
  fs.renameSync(tmpPath, filePath);
}

/**
 * Generates an offline-mode Minecraft UUID v3 ("OfflinePlayer:<name>") as fallback
 * if a player is not in usercache.json and Mojang lookup fails.
 */
function offlineUuid(username: string): string {
  const hash = crypto.createHash('md5').update(`OfflinePlayer:${username}`, 'utf8').digest();
  hash[6] = (hash[6]! & 0x0f) | 0x30;
  hash[8] = (hash[8]! & 0x3f) | 0x80;
  const hex = hash.toString('hex');
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}

async function resolvePlayerUuid(serverRoot: string, username: string): Promise<{ uuid: string; name: string }> {
  const cache = readJsonArray<{ uuid: string; name: string }>(path.join(serverRoot, 'usercache.json'));
  const cached = cache.find((c) => c.name.toLowerCase() === username.toLowerCase());
  if (cached) return { uuid: cached.uuid, name: cached.name };

  try {
    const res = await fetch(`https://api.mojang.com/users/profiles/minecraft/${encodeURIComponent(username)}`, {
      signal: AbortSignal.timeout(3000),
    });
    if (res.ok) {
      const data = (await res.json()) as { id?: string; name?: string };
      if (data.id && data.id.length === 32) {
        const formatted = `${data.id.slice(0, 8)}-${data.id.slice(8, 12)}-${data.id.slice(12, 16)}-${data.id.slice(16, 20)}-${data.id.slice(20)}`;
        return { uuid: formatted, name: data.name || username };
      }
    }
  } catch {
    // Fallback to offline UUID if no internet or offline-mode player
  }
  return { uuid: offlineUuid(username), name: username };
}

export function readPlayerLists(serverRoot: string): PlayerListsData {
  const root = path.resolve(serverRoot);
  return {
    whitelist: readJsonArray(path.join(root, 'whitelist.json')),
    ops: readJsonArray(path.join(root, 'ops.json')),
    bannedPlayers: readJsonArray(path.join(root, 'banned-players.json')),
    bannedIps: readJsonArray(path.join(root, 'banned-ips.json')),
    usercache: readJsonArray(path.join(root, 'usercache.json')),
  };
}

export async function addWhitelistOffline(serverRoot: string, username: string): Promise<void> {
  const file = path.join(path.resolve(serverRoot), 'whitelist.json');
  const list = readJsonArray<{ uuid: string; name: string }>(file);
  if (list.some((p) => p.name.toLowerCase() === username.toLowerCase())) return;
  const resolved = await resolvePlayerUuid(serverRoot, username);
  list.push(resolved);
  writeJsonArrayAtomic(file, list);
}

export function removeWhitelistOffline(serverRoot: string, username: string): void {
  const file = path.join(path.resolve(serverRoot), 'whitelist.json');
  const list = readJsonArray<{ uuid: string; name: string }>(file);
  const filtered = list.filter((p) => p.name.toLowerCase() !== username.toLowerCase());
  writeJsonArrayAtomic(file, filtered);
}

export async function addOpOffline(serverRoot: string, username: string, level = 4): Promise<void> {
  const file = path.join(path.resolve(serverRoot), 'ops.json');
  const list = readJsonArray<{ uuid: string; name: string; level: number; bypassesPlayerLimit: boolean }>(file);
  const existing = list.find((p) => p.name.toLowerCase() === username.toLowerCase());
  if (existing) {
    existing.level = level;
  } else {
    const resolved = await resolvePlayerUuid(serverRoot, username);
    list.push({ ...resolved, level, bypassesPlayerLimit: false });
  }
  writeJsonArrayAtomic(file, list);
}

export function removeOpOffline(serverRoot: string, username: string): void {
  const file = path.join(path.resolve(serverRoot), 'ops.json');
  const list = readJsonArray<{ uuid: string; name: string; level: number }>(file);
  const filtered = list.filter((p) => p.name.toLowerCase() !== username.toLowerCase());
  writeJsonArrayAtomic(file, filtered);
}

export async function banPlayerOffline(serverRoot: string, username: string, reason = 'Banned by operator'): Promise<void> {
  const file = path.join(path.resolve(serverRoot), 'banned-players.json');
  const list = readJsonArray<Record<string, string>>(file);
  if (list.some((p) => (p.name || '').toLowerCase() === username.toLowerCase())) return;
  const resolved = await resolvePlayerUuid(serverRoot, username);
  list.push({
    uuid: resolved.uuid,
    name: resolved.name,
    created: new Date().toISOString(),
    source: 'Minecraft Server Manager',
    expires: 'forever',
    reason,
  });
  writeJsonArrayAtomic(file, list);
}

export function pardonPlayerOffline(serverRoot: string, username: string): void {
  const file = path.join(path.resolve(serverRoot), 'banned-players.json');
  const list = readJsonArray<Record<string, string>>(file);
  const filtered = list.filter((p) => (p.name || '').toLowerCase() !== username.toLowerCase());
  writeJsonArrayAtomic(file, filtered);
}

export function pardonIpOffline(serverRoot: string, ip: string): void {
  const file = path.join(path.resolve(serverRoot), 'banned-ips.json');
  const list = readJsonArray<Record<string, string>>(file);
  const filtered = list.filter((entry) => entry.ip !== ip);
  writeJsonArrayAtomic(file, filtered);
}
