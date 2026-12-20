import fs from 'node:fs';

export interface ParsedProperties {
  entries: Record<string, string>;
  raw: string;
}

/**
 * Unescapes a Java .properties value (e.g. `minecraft\:normal` -> `minecraft:normal`, `\!` -> `!`).
 */
export function unescapeJavaProperty(value: string): string {
  let out = '';
  for (let i = 0; i < value.length; i++) {
    const ch = value[i]!;
    if (ch === '\\' && i + 1 < value.length) {
      const next = value[i + 1]!;
      if (next === 'n') {
        out += '\n';
        i++;
      } else if (next === 'r') {
        out += '\r';
        i++;
      } else if (next === 't') {
        out += '\t';
        i++;
      } else if (next === 'u' && i + 5 < value.length) {
        const hex = value.slice(i + 2, i + 6);
        if (/^[0-9a-fA-F]{4}$/.test(hex)) {
          out += String.fromCharCode(parseInt(hex, 16));
          i += 5;
          continue;
        }
        out += next;
        i++;
      } else {
        out += next;
        i++;
      }
    } else {
      out += ch;
    }
  }
  return out;
}

/**
 * Escapes a value cleanly for Minecraft's Java .properties format, matching
 * Minecraft's own `java.util.Properties.store()` conventions.
 */
export function escapeJavaProperty(value: string): string {
  let out = '';
  for (let i = 0; i < value.length; i++) {
    const ch = value[i]!;
    switch (ch) {
      case '\\':
        out += '\\\\';
        break;
      case '\n':
        out += '\\n';
        break;
      case '\r':
        out += '\\r';
        break;
      case '\t':
        out += '\\t';
        break;
      case ':':
      case '=':
      case '!':
      case '#':
        out += `\\${ch}`;
        break;
      default:
        out += ch;
    }
  }
  return out;
}

export function parseServerProperties(raw: string): ParsedProperties {
  const entries: Record<string, string> = {};
  const lines = raw.split(/\r?\n/);

  for (const line of lines) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith('#') || trimmed.startsWith('!')) continue;

    // Find unescaped '=' or ':' separator
    let sepIdx = -1;
    for (let i = 0; i < line.length; i++) {
      if (line[i] === '\\') {
        i++;
        continue;
      }
      if (line[i] === '=' || line[i] === ':') {
        sepIdx = i;
        break;
      }
    }
    if (sepIdx === -1) continue;

    const rawKey = line.slice(0, sepIdx).trim();
    const rawVal = line.slice(sepIdx + 1);
    const key = unescapeJavaProperty(rawKey);
    entries[key] = unescapeJavaProperty(rawVal);
  }

  return { entries, raw };
}

export function readServerPropertiesFile(filePath: string): ParsedProperties {
  if (!fs.existsSync(filePath)) {
    return { entries: {}, raw: '' };
  }
  const raw = fs.readFileSync(filePath, 'utf8');
  return parseServerProperties(raw);
}

/**
 * Updates `server.properties` in place while preserving comments, line order,
 * original escaping for untouched lines, and all unknown/version-specific keys.
 */
export function serializeServerProperties(
  originalRaw: string,
  updates: Record<string, string>,
): string {
  const eol = originalRaw.includes('\r\n') ? '\r\n' : '\n';
  const lines = originalRaw ? originalRaw.split(/\r?\n/) : ['#Minecraft server properties'];
  const writtenKeys = new Set<string>();

  const outLines = lines.map((line) => {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith('#') || trimmed.startsWith('!')) return line;

    let sepIdx = -1;
    for (let i = 0; i < line.length; i++) {
      if (line[i] === '\\') {
        i++;
        continue;
      }
      if (line[i] === '=' || line[i] === ':') {
        sepIdx = i;
        break;
      }
    }
    if (sepIdx === -1) return line;

    const rawKey = line.slice(0, sepIdx).trim();
    const key = unescapeJavaProperty(rawKey);
    if (Object.prototype.hasOwnProperty.call(updates, key)) {
      writtenKeys.add(key);
      const currentVal = unescapeJavaProperty(line.slice(sepIdx + 1));
      const nextVal = updates[key] ?? '';
      if (currentVal === nextVal) {
        return line; // Preserve untouched line byte-for-byte
      }
      return `${rawKey}=${escapeJavaProperty(nextVal)}`;
    }
    return line;
  });

  // Append any newly added keys not present in originalRaw
  for (const [key, value] of Object.entries(updates)) {
    if (!writtenKeys.has(key)) {
      outLines.push(`${key}=${escapeJavaProperty(value)}`);
    }
  }

  return outLines.join(eol);
}
