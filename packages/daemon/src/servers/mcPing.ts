import net from 'node:net';

export interface McPingResult {
  online: boolean;
  versionName?: string;
  protocol?: number;
  playersOnline: number;
  playersMax: number;
  samplePlayers: Array<{ name: string; id: string }>;
  motd?: string;
  latencyMs: number;
}

function writeVarInt(value: number): Buffer {
  const bytes: number[] = [];
  let v = value >>> 0;
  do {
    let temp = v & 0x7f;
    v >>>= 7;
    if (v !== 0) temp |= 0x80;
    bytes.push(temp);
  } while (v !== 0);
  return Buffer.from(bytes);
}

function readVarInt(buf: Buffer, offset: number): { value: number; bytesRead: number } | null {
  let numRead = 0;
  let result = 0;
  let read = 0;
  do {
    if (offset + numRead >= buf.length) return null;
    read = buf[offset + numRead]!;
    const value = read & 0x7f;
    result |= value << (7 * numRead);
    numRead++;
    if (numRead > 5) throw new Error('VarInt too big');
  } while ((read & 0x80) !== 0);
  return { value: result, bytesRead: numRead };
}

function writeMcString(str: string): Buffer {
  const strBuf = Buffer.from(str, 'utf8');
  return Buffer.concat([writeVarInt(strBuf.length), strBuf]);
}

function framePacket(packetId: number, payload: Buffer): Buffer {
  const body = Buffer.concat([writeVarInt(packetId), payload]);
  return Buffer.concat([writeVarInt(body.length), body]);
}

function extractMotdText(description: unknown): string | undefined {
  if (typeof description === 'string') return description;
  if (description && typeof description === 'object') {
    const obj = description as { text?: string; extra?: Array<{ text?: string }> };
    let text = obj.text || '';
    if (Array.isArray(obj.extra)) {
      text += obj.extra.map((e) => (typeof e === 'string' ? e : e.text || '')).join('');
    }
    return text.trim() || undefined;
  }
  return undefined;
}

/**
 * Queries a local Minecraft Java server using the standard Server List Ping (SLP)
 * TCP protocol. Works across Vanilla, Fabric, Forge, NeoForge, Paper, and Spigot
 * without requiring RCON or UDP Query to be enabled.
 */
export function pingMinecraftServer(
  host: string,
  port: number,
  timeoutMs = 2000,
): Promise<McPingResult | null> {
  return new Promise((resolve) => {
    const start = Date.now();
    const socket = net.createConnection({ host, port });
    let buffer = Buffer.alloc(0);
    let settled = false;

    const finish = (result: McPingResult | null) => {
      if (settled) return;
      settled = true;
      socket.destroy();
      resolve(result);
    };

    socket.setTimeout(timeoutMs);
    socket.on('timeout', () => finish(null));
    socket.on('error', () => finish(null));

    socket.on('connect', () => {
      const portBuf = Buffer.alloc(2);
      portBuf.writeUInt16BE(port, 0);
      const handshakePayload = Buffer.concat([
        writeVarInt(765), // Modern protocol number (servers respond with status regardless)
        writeMcString(host),
        portBuf,
        writeVarInt(1), // Next state = 1 (Status)
      ]);
      const handshake = framePacket(0x00, handshakePayload);
      const statusRequest = framePacket(0x00, Buffer.alloc(0));
      socket.write(Buffer.concat([handshake, statusRequest]));
    });

    socket.on('data', (chunk) => {
      buffer = Buffer.concat([buffer, chunk]);
      try {
        const packetLen = readVarInt(buffer, 0);
        if (!packetLen) return;
        const totalNeeded = packetLen.bytesRead + packetLen.value;
        if (buffer.length < totalNeeded) return;

        let offset = packetLen.bytesRead;
        const packetId = readVarInt(buffer, offset);
        if (!packetId || packetId.value !== 0x00) {
          finish(null);
          return;
        }
        offset += packetId.bytesRead;

        const jsonLen = readVarInt(buffer, offset);
        if (!jsonLen) return;
        offset += jsonLen.bytesRead;

        const jsonStr = buffer.subarray(offset, offset + jsonLen.value).toString('utf8');
        const parsed = JSON.parse(jsonStr) as {
          version?: { name?: string; protocol?: number };
          players?: {
            max?: number;
            online?: number;
            sample?: Array<{ name: string; id: string }>;
          };
          description?: unknown;
        };

        finish({
          online: true,
          versionName: parsed.version?.name,
          protocol: parsed.version?.protocol,
          playersOnline: parsed.players?.online ?? 0,
          playersMax: parsed.players?.max ?? 20,
          samplePlayers: parsed.players?.sample ?? [],
          motd: extractMotdText(parsed.description),
          latencyMs: Date.now() - start,
        });
      } catch {
        finish(null);
      }
    });
  });
}
