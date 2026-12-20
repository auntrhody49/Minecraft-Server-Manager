import fs from 'node:fs';
import path from 'node:path';
import type { DetectedServerInfo, ServerLaunchConfig, ServerLoader } from '@msm/shared';
import { readServerPropertiesFile } from '../configs/propertiesParser.js';

/**
 * Tokenizes a Windows command line respecting double quotes, e.g.:
 * `"C:\Program Files\Zulu\zulu-17\bin\java.exe" @user_jvm_args.txt -Xmx6G`
 */
function tokenizeCommandLine(line: string): string[] {
  const tokens: string[] = [];
  let current = '';
  let inQuotes = false;

  for (let i = 0; i < line.length; i++) {
    const ch = line[i]!;
    if (ch === '"') {
      inQuotes = !inQuotes;
      continue;
    }
    if (!inQuotes && /\s/.test(ch)) {
      if (current.length > 0) {
        tokens.push(current);
        current = '';
      }
      continue;
    }
    current += ch;
  }
  if (current.length > 0) tokens.push(current);
  return tokens;
}

function parseRamToMb(flag: string): number | undefined {
  const m = /^-Xm[xs](\d+)([KMGkmg]?)$/.exec(flag);
  if (!m) return undefined;
  const val = parseInt(m[1]!, 10);
  const unit = (m[2] || 'M').toUpperCase();
  if (unit === 'G') return val * 1024;
  if (unit === 'K') return Math.round(val / 1024);
  return val;
}

function parseUserJvmArgs(serverPath: string): { minRamMb?: number; maxRamMb?: number; flags: string[] } {
  const file = path.join(serverPath, 'user_jvm_args.txt');
  if (!fs.existsSync(file)) return { flags: [] };
  const raw = fs.readFileSync(file, 'utf8');
  let minRamMb: number | undefined;
  let maxRamMb: number | undefined;
  const flags: string[] = [];

  for (const line of raw.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith('#')) continue;
    for (const token of tokenizeCommandLine(trimmed)) {
      flags.push(token);
      if (token.startsWith('-Xmx')) maxRamMb = parseRamToMb(token);
      if (token.startsWith('-Xms')) minRamMb = parseRamToMb(token);
    }
  }
  return { minRamMb, maxRamMb, flags };
}

function findForgeOrNeoForgeArgsFile(serverPath: string): { loader: 'forge' | 'neoforge'; relPath: string; mcVersion?: string } | null {
  const checks: Array<{ loader: 'forge' | 'neoforge'; base: string }> = [
    { loader: 'neoforge', base: path.join('libraries', 'net', 'neoforged', 'neoforge') },
    { loader: 'forge', base: path.join('libraries', 'net', 'minecraftforge', 'forge') },
  ];

  for (const check of checks) {
    const absBase = path.join(serverPath, check.base);
    if (!fs.existsSync(absBase)) continue;
    try {
      const versions = fs.readdirSync(absBase, { withFileTypes: true }).filter((d) => d.isDirectory());
      for (const verDir of versions) {
        const winArgs = path.join(absBase, verDir.name, 'win_args.txt');
        if (fs.existsSync(winArgs)) {
          const mcMatch = /^(\d+\.\d+(?:\.\d+)?)/.exec(verDir.name);
          return {
            loader: check.loader,
            relPath: path.join(check.base, verDir.name, 'win_args.txt').replace(/\\/g, '/'),
            mcVersion: mcMatch?.[1],
          };
        }
      }
    } catch {
      // Ignore unreadable subdirs
    }
  }
  return null;
}

function detectMcVersionFromFolder(serverPath: string, loader: ServerLoader): string | undefined {
  // 1. Check versions/ folder (Fabric / Vanilla / Paper)
  const versionsDir = path.join(serverPath, 'versions');
  if (fs.existsSync(versionsDir)) {
    try {
      const dirs = fs.readdirSync(versionsDir, { withFileTypes: true }).filter((d) => d.isDirectory());
      if (dirs.length > 0) {
        return dirs[dirs.length - 1]!.name;
      }
    } catch {
      // ignore
    }
  }

  // 2. Check .fabric/remappedJars for minecraft-<ver>
  const remappedDir = path.join(serverPath, '.fabric', 'remappedJars');
  if (fs.existsSync(remappedDir)) {
    try {
      const dirs = fs.readdirSync(remappedDir);
      for (const d of dirs) {
        const m = /minecraft-([0-9.]+)/.exec(d);
        if (m?.[1]) return m[1];
      }
    } catch {
      // ignore
    }
  }

  // 3. Check version_history.json (Paper/Purpur)
  if (loader === 'paper' || loader === 'purpur' || loader === 'spigot') {
    const vhPath = path.join(serverPath, 'version_history.json');
    if (fs.existsSync(vhPath)) {
      try {
        const parsed = JSON.parse(fs.readFileSync(vhPath, 'utf8')) as { currentVersion?: string };
        const m = /MC:\s*([0-9.]+)/.exec(parsed.currentVersion || '');
        if (m?.[1]) return m[1];
      } catch {
        // ignore
      }
    }
  }

  // 4. Fallback: infer from fabric-api jar name in mods/
  const modsDir = path.join(serverPath, 'mods');
  if (fs.existsSync(modsDir)) {
    try {
      const files = fs.readdirSync(modsDir);
      for (const f of files) {
        const m = /fabric-api-[0-9.]+\+([0-9.]+)\.jar/i.exec(f);
        if (m?.[1]) return m[1];
      }
    } catch {
      // ignore
    }
  }

  return undefined;
}

interface ParsedScriptResult {
  javaPath?: string;
  minRamMb?: number;
  maxRamMb?: number;
  jvmArgs: string[];
  serverJar?: string;
  useJvmArgsFile: boolean;
  forgeArgsFile?: string;
  extraProgramArgs: string[];
  hasPause: boolean;
  hasRestartLoop: boolean;
}

function parseLaunchScript(scriptFullPath: string): ParsedScriptResult | null {
  if (!fs.existsSync(scriptFullPath)) return null;
  const raw = fs.readFileSync(scriptFullPath, 'utf8');
  const lines = raw.split(/\r?\n/);

  let hasPause = false;
  let hasRestartLoop = false;
  let javaLine: string | null = null;

  for (const line of lines) {
    const trimmed = line.trim();
    if (!trimmed || /^(@echo|rem\b|::|#)/i.test(trimmed)) continue;
    if (/^pause\b/i.test(trimmed)) {
      hasPause = true;
      continue;
    }
    if (/^goto\b/i.test(trimmed)) {
      hasRestartLoop = true;
      continue;
    }
    if (/^(?:"[^"]*java(?:\.exe)?"|java(?:\.exe)?)\s+/i.test(trimmed)) {
      javaLine = trimmed;
    }
  }

  if (!javaLine) return null;

  const tokens = tokenizeCommandLine(javaLine);
  const javaPath = tokens[0] || 'java';
  const jvmArgs: string[] = [];
  const extraProgramArgs: string[] = [];
  let minRamMb: number | undefined;
  let maxRamMb: number | undefined;
  let serverJar: string | undefined;
  let useJvmArgsFile = false;
  let forgeArgsFile: string | undefined;
  let afterTarget = false;

  for (let i = 1; i < tokens.length; i++) {
    const tok = tokens[i]!;
    if (tok === '%*' || tok === '$args') continue;

    if (!afterTarget && tok === '-jar' && i + 1 < tokens.length) {
      serverJar = tokens[i + 1];
      afterTarget = true;
      i++;
      continue;
    }

    if (!afterTarget && tok.startsWith('@')) {
      const ref = tok.slice(1);
      if (/user_jvm_args\.txt$/i.test(ref)) {
        useJvmArgsFile = true;
      } else if (/win_args\.txt$/i.test(ref)) {
        forgeArgsFile = ref.replace(/\\/g, '/');
        afterTarget = true;
      } else {
        jvmArgs.push(tok);
      }
      continue;
    }

    if (!afterTarget) {
      if (tok.startsWith('-Xmx')) {
        maxRamMb = parseRamToMb(tok);
      } else if (tok.startsWith('-Xms')) {
        minRamMb = parseRamToMb(tok);
      } else {
        jvmArgs.push(tok);
      }
    } else {
      extraProgramArgs.push(tok);
    }
  }

  if (!extraProgramArgs.some((a) => a.toLowerCase() === 'nogui')) {
    extraProgramArgs.push('nogui');
  }

  return {
    javaPath,
    minRamMb,
    maxRamMb,
    jvmArgs,
    serverJar,
    useJvmArgsFile,
    forgeArgsFile,
    extraProgramArgs,
    hasPause,
    hasRestartLoop,
  };
}

/**
 * Inspects a Minecraft server directory strictly read-only (zero files written or moved)
 * and extracts loader type, launch config, Java path, RAM, port, and warnings.
 */
export function detectServerDirectory(dirPath: string): DetectedServerInfo {
  const absPath = path.resolve(dirPath);
  if (!fs.existsSync(absPath) || !fs.statSync(absPath).isDirectory()) {
    throw new Error(`Directory does not exist: ${absPath}`);
  }

  const entries = fs.readdirSync(absPath, { withFileTypes: true });
  const files = entries.filter((e) => e.isFile()).map((e) => e.name);
  const dirs = new Set(entries.filter((e) => e.isDirectory()).map((e) => e.name.toLowerCase()));

  const detectedScripts = files.filter((f) => /\.(bat|cmd|ps1)$/i.test(f));
  const detectedJars = files.filter((f) => /\.jar$/i.test(f));
  const warnings: string[] = [];

  // Prefer run.bat / start.bat / launch.bat in priority order
  const scriptPriority = ['run.bat', 'start.bat', 'launch.bat', 'server.bat', 'start.ps1', 'run.ps1'];
  const primaryScript =
    scriptPriority.find((p) => detectedScripts.some((s) => s.toLowerCase() === p)) ||
    detectedScripts[0];

  const parsedScript = primaryScript
    ? parseLaunchScript(path.join(absPath, primaryScript))
    : null;

  const forgeInfo = findForgeOrNeoForgeArgsFile(absPath);
  const hasFabricLauncher =
    files.some((f) => /fabric-server-launch.*\.jar$/i.test(f)) ||
    files.includes('fabric-server-launcher.properties') ||
    dirs.has('.fabric');

  // Determine loader based on actual launch target FIRST (avoids false positives from leftover plugins/ folders!)
  let loader: ServerLoader = 'unknown';
  let mcVersion: string | undefined;

  if (parsedScript?.forgeArgsFile) {
    loader = /neoforged/i.test(parsedScript.forgeArgsFile) ? 'neoforge' : 'forge';
    const m = /\/(\d+\.\d+(?:\.\d+)?)/.exec(parsedScript.forgeArgsFile);
    mcVersion = m?.[1];
  } else if (parsedScript?.serverJar && /fabric/i.test(parsedScript.serverJar)) {
    loader = 'fabric';
  } else if (parsedScript?.serverJar && /purpur/i.test(parsedScript.serverJar)) {
    loader = 'purpur';
  } else if (parsedScript?.serverJar && /paper/i.test(parsedScript.serverJar)) {
    loader = 'paper';
  } else if (parsedScript?.serverJar && /spigot/i.test(parsedScript.serverJar)) {
    loader = 'spigot';
  } else if (forgeInfo) {
    loader = forgeInfo.loader;
    mcVersion = forgeInfo.mcVersion;
  } else if (hasFabricLauncher) {
    loader = 'fabric';
  } else if (detectedJars.some((j) => /purpur/i.test(j))) {
    loader = 'purpur';
  } else if (detectedJars.some((j) => /paper/i.test(j))) {
    loader = 'paper';
  } else if (detectedJars.some((j) => /spigot/i.test(j))) {
    loader = 'spigot';
  } else if (detectedJars.some((j) => /^server\.jar$/i.test(j))) {
    loader = 'vanilla';
  }

  if (!mcVersion) {
    mcVersion = detectMcVersionFromFolder(absPath, loader);
  }

  // Parse user_jvm_args.txt if present
  const userJvm = parseUserJvmArgs(absPath);
  const hasUserJvmFile = files.some((f) => f.toLowerCase() === 'user_jvm_args.txt');

  // Build launch config
  const defaultJar =
    parsedScript?.serverJar ||
    detectedJars.find((j) => /fabric-server-launch/i.test(j)) ||
    detectedJars.find((j) => /(paper|purpur|spigot)/i.test(j)) ||
    detectedJars.find((j) => /^server\.jar$/i.test(j)) ||
    detectedJars[0];

  const launch: ServerLaunchConfig = {
    mode: 'java-direct',
    javaPath: parsedScript?.javaPath || 'java',
    minRamMb: parsedScript?.minRamMb ?? userJvm.minRamMb,
    maxRamMb: parsedScript?.maxRamMb ?? userJvm.maxRamMb ?? 4096,
    jvmArgs: parsedScript?.jvmArgs ?? [],
    serverJar: parsedScript?.forgeArgsFile || forgeInfo ? undefined : defaultJar,
    useJvmArgsFile: parsedScript?.useJvmArgsFile ?? (Boolean(forgeInfo) && hasUserJvmFile),
    forgeArgsFile: parsedScript?.forgeArgsFile ?? forgeInfo?.relPath,
    scriptPath: primaryScript,
    extraProgramArgs: parsedScript?.extraProgramArgs ?? ['nogui'],
    gracefulStopTimeoutSec: loader === 'forge' || loader === 'neoforge' ? 60 : 45,
  };

  if (parsedScript?.hasPause) {
    warnings.push(
      `Detected "pause" in ${primaryScript}. Using Direct Java Mode automatically avoids hanging on exit and enables headless pre-login WoL boot.`,
    );
  }
  if (parsedScript && !parsedScript.extraProgramArgs.includes('nogui')) {
    warnings.push('Added "nogui" automatically so the server runs cleanly in the background without opening a Swing window.');
  }
  if (loader === 'fabric' && dirs.has('plugins')) {
    warnings.push(
      'Detected active Fabric launcher alongside an older plugins/ folder — classified as Fabric without modifying any folders.',
    );
  }

  // Read server.properties
  const props = readServerPropertiesFile(path.join(absPath, 'server.properties')).entries;
  const port = parseInt(props['server-port'] || '25565', 10) || 25565;
  const maxPlayers = parseInt(props['max-players'] || '20', 10) || 20;
  const motd = props['motd'] || undefined;

  const levelName = props['level-name'] || 'world';
  const hasServerConfigDir = fs.existsSync(path.join(absPath, levelName, 'serverconfig'));

  return {
    suggestedName: path.basename(absPath),
    path: absPath,
    loader,
    mcVersion,
    port,
    motd,
    maxPlayers,
    launch,
    detectedScripts,
    detectedJars,
    hasModsDir: dirs.has('mods'),
    hasPluginsDir: dirs.has('plugins'),
    hasServerConfigDir,
    warnings,
  };
}

/**
 * Scans immediate subdirectories of a parent folder (e.g. `C:\`) to find
 * existing Minecraft servers without reading unrelated system folders.
 */
export function scanDirectoryForServers(parentDir: string): DetectedServerInfo[] {
  const absParent = path.resolve(parentDir);
  if (!fs.existsSync(absParent)) return [];

  const results: DetectedServerInfo[] = [];
  let entries: fs.Dirent[];
  try {
    entries = fs.readdirSync(absParent, { withFileTypes: true });
  } catch {
    return [];
  }

  const skipDirs = new Set([
    'windows',
    'program files',
    'program files (x86)',
    'programdata',
    'users',
    '$recycle.bin',
    'system volume information',
    'perflogs',
    'recovery',
    'intel',
    'amd',
    'nvidia',
    'msocache',
  ]);

  for (const entry of entries) {
    if (!entry.isDirectory()) continue;
    if (skipDirs.has(entry.name.toLowerCase())) continue;

    const candidate = path.join(absParent, entry.name);
    try {
      const hasProps = fs.existsSync(path.join(candidate, 'server.properties'));
      const hasEula = fs.existsSync(path.join(candidate, 'eula.txt'));
      if (!hasProps && !hasEula) continue;

      const info = detectServerDirectory(candidate);
      results.push(info);
    } catch {
      // Skip inaccessible folders silently
    }
  }

  return results;
}
