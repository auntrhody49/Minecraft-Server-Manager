import { execFile } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import type { JavaInstallation } from '@msm/shared';

function probeJavaVersion(javaExe: string): Promise<JavaInstallation | null> {
  return new Promise((resolve) => {
    execFile(javaExe, ['-version'], { timeout: 3000, windowsHide: true }, (err, stdout, stderr) => {
      if (err) return resolve(null);
      const output = `${stderr || ''}\n${stdout || ''}`;
      const verMatch = /version "([^"]+)"/.exec(output);
      const version = verMatch?.[1] || 'unknown';
      let majorVersion: number | undefined;
      const majorMatch = /^(?:1\.)?(\d+)/.exec(version);
      if (majorMatch?.[1]) majorVersion = parseInt(majorMatch[1], 10);

      let vendor: string | undefined;
      if (/Temurin|Adoptium/i.test(output)) vendor = 'Eclipse Adoptium (Temurin)';
      else if (/Zulu|Azul/i.test(output)) vendor = 'Azul Zulu';
      else if (/Microsoft/i.test(output)) vendor = 'Microsoft OpenJDK';
      else if (/Corretto/i.test(output)) vendor = 'Amazon Corretto';
      else if (/GraalVM/i.test(output)) vendor = 'GraalVM';
      else if (/OpenJDK/i.test(output)) vendor = 'OpenJDK';
      else if (/Java\(TM\)/i.test(output)) vendor = 'Oracle Java';

      resolve({ path: javaExe, version, vendor, majorVersion });
    });
  });
}

export async function detectJavaInstallations(): Promise<JavaInstallation[]> {
  const candidates = new Set<string>();

  const searchRoots = [
    'C:\\Program Files\\Java',
    'C:\\Program Files\\Eclipse Adoptium',
    'C:\\Program Files\\Zulu',
    'C:\\Program Files\\AdoptOpenJDK',
    'C:\\Program Files\\Microsoft',
    'C:\\Program Files\\Amazon Corretto',
    'C:\\Program Files\\BellSoft',
    'C:\\Program Files (x86)\\Java',
  ];

  for (const root of searchRoots) {
    if (!fs.existsSync(root)) continue;
    try {
      const dirs = fs.readdirSync(root, { withFileTypes: true }).filter((d) => d.isDirectory());
      for (const dir of dirs) {
        const exe = path.join(root, dir.name, 'bin', 'java.exe');
        if (fs.existsSync(exe)) candidates.add(exe);
      }
    } catch {
      // ignore
    }
  }

  // Also check JAVA_HOME and PATH `java`
  if (process.env.JAVA_HOME) {
    const exe = path.join(process.env.JAVA_HOME, 'bin', 'java.exe');
    if (fs.existsSync(exe)) candidates.add(exe);
  }

  await new Promise<void>((resolve) => {
    execFile('where', ['java'], { timeout: 2000, windowsHide: true }, (_err, stdout) => {
      for (const line of (stdout || '').split(/\r?\n/)) {
        const trimmed = line.trim();
        if (trimmed && fs.existsSync(trimmed)) candidates.add(trimmed);
      }
      resolve();
    });
  });

  const probed = await Promise.all(Array.from(candidates).map((exe) => probeJavaVersion(exe)));
  return probed
    .filter((item): item is JavaInstallation => item !== null)
    .sort((a, b) => (b.majorVersion ?? 0) - (a.majorVersion ?? 0));
}

export function detectNotepadPlusPlus(): string | null {
  const candidates = [
    'C:\\Program Files\\Notepad++\\notepad++.exe',
    'C:\\Program Files (x86)\\Notepad++\\notepad++.exe',
  ];
  for (const c of candidates) {
    if (fs.existsSync(c)) return c;
  }
  return null;
}

export function detectGoogleDriveDesktopFolders(): string[] {
  const found: string[] = [];
  const letters = ['G', 'H', 'I', 'D', 'E', 'F'];
  for (const l of letters) {
    const myDrive = `${l}:\\My Drive`;
    if (fs.existsSync(myDrive)) {
      found.push(myDrive);
    }
  }
  const userProfile = process.env.USERPROFILE;
  if (userProfile) {
    const alt = path.join(userProfile, 'Google Drive');
    if (fs.existsSync(alt)) found.push(alt);
  }
  return found;
}
