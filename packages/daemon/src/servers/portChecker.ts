import net from 'node:net';
import path from 'node:path';
import type { PortConflict, ServerProfile } from '@msm/shared';
import { readServerPropertiesFile } from '../configs/propertiesParser.js';

export interface ServerPortInfo {
  serverPort: number;
  rconEnabled: boolean;
  rconPort: number;
  queryEnabled: boolean;
  queryPort: number;
  maxPlayers: number;
  motd?: string;
}

export function readServerPortInfo(serverPath: string): ServerPortInfo {
  const props = readServerPropertiesFile(path.join(serverPath, 'server.properties')).entries;
  return {
    serverPort: parseInt(props['server-port'] || '25565', 10) || 25565,
    rconEnabled: (props['enable-rcon'] || 'false').toLowerCase() === 'true',
    rconPort: parseInt(props['rcon.port'] || '25575', 10) || 25575,
    queryEnabled: (props['enable-query'] || 'false').toLowerCase() === 'true',
    queryPort: parseInt(props['query.port'] || '25565', 10) || 25565,
    maxPlayers: parseInt(props['max-players'] || '20', 10) || 20,
    motd: props['motd'] || undefined,
  };
}

/**
 * Checks whether a TCP port is currently open/bound on 127.0.0.1.
 */
export function isLocalTcpPortInUse(port: number, timeoutMs = 400): Promise<boolean> {
  return new Promise((resolve) => {
    const socket = net.createConnection({ host: '127.0.0.1', port });
    let done = false;
    const finish = (inUse: boolean) => {
      if (done) return;
      done = true;
      socket.destroy();
      resolve(inUse);
    };
    socket.setTimeout(timeoutMs);
    socket.on('connect', () => finish(true));
    socket.on('timeout', () => finish(false));
    socket.on('error', () => finish(false));
  });
}

/**
 * Detects port collisions between the target server and:
 * 1) Other configured servers in Minecraft Server Manager (server-port, enabled rcon.port, enabled query.port)
 * 2) Live TCP processes listening on that port if the target server itself is not running.
 */
export async function detectPortConflicts(
  target: ServerProfile,
  allServers: ServerProfile[],
  isTargetRunning: boolean,
): Promise<PortConflict[]> {
  const conflicts: PortConflict[] = [];
  const targetInfo = readServerPortInfo(target.path);

  for (const other of allServers) {
    if (other.id === target.id) continue;
    const otherInfo = readServerPortInfo(other.path);

    if (targetInfo.serverPort === otherInfo.serverPort) {
      conflicts.push({
        port: targetInfo.serverPort,
        kind: 'server-port',
        conflictWith: other.name,
      });
    }
    if (targetInfo.rconEnabled && otherInfo.rconEnabled && targetInfo.rconPort === otherInfo.rconPort) {
      conflicts.push({
        port: targetInfo.rconPort,
        kind: 'rcon-port',
        conflictWith: other.name,
      });
    }
    if (targetInfo.queryEnabled && otherInfo.queryEnabled && targetInfo.queryPort === otherInfo.queryPort) {
      conflicts.push({
        port: targetInfo.queryPort,
        kind: 'query-port',
        conflictWith: other.name,
      });
    }
  }

  if (!isTargetRunning) {
    const inUse = await isLocalTcpPortInUse(targetInfo.serverPort);
    if (inUse) {
      conflicts.push({
        port: targetInfo.serverPort,
        kind: 'server-port',
        conflictWith: 'Another active process on this PC',
        liveProcess: true,
      });
    }
  }

  return conflicts;
}
