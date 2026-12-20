import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import type { AuditLogEntry } from '@msm/shared';
import { getDataDir } from '../config/paths.js';

const MAX_MEMORY_ENTRIES = 500;
const MAX_FILE_BYTES = 5 * 1024 * 1024; // 5 MB rotation threshold

export class AuditLog {
  private readonly logPath: string;
  private entries: AuditLogEntry[] = [];

  constructor() {
    this.logPath = path.join(getDataDir(), 'audit.log.jsonl');
    this.loadRecent();
  }

  private loadRecent(): void {
    try {
      if (!fs.existsSync(this.logPath)) return;
      const raw = fs.readFileSync(this.logPath, 'utf8');
      const lines = raw.split(/\r?\n/).filter(Boolean);
      const tail = lines.slice(-MAX_MEMORY_ENTRIES);
      const parsed: AuditLogEntry[] = [];
      for (const line of tail) {
        try {
          parsed.push(JSON.parse(line) as AuditLogEntry);
        } catch {
          // Skip malformed line
        }
      }
      this.entries = parsed.reverse();
    } catch {
      this.entries = [];
    }
  }

  record(input: Omit<AuditLogEntry, 'id' | 'timestamp'>): AuditLogEntry {
    const entry: AuditLogEntry = {
      id: `aud-${crypto.randomBytes(5).toString('hex')}`,
      timestamp: new Date().toISOString(),
      ...input,
    };

    this.entries.unshift(entry);
    if (this.entries.length > MAX_MEMORY_ENTRIES) {
      this.entries.pop();
    }

    try {
      if (fs.existsSync(this.logPath)) {
        const stat = fs.statSync(this.logPath);
        if (stat.size > MAX_FILE_BYTES) {
          const prevPath = `${this.logPath}.prev`;
          if (fs.existsSync(prevPath)) fs.unlinkSync(prevPath);
          fs.renameSync(this.logPath, prevPath);
        }
      }
      fs.appendFileSync(this.logPath, `${JSON.stringify(entry)}\n`, 'utf8');
    } catch {
      // Non-fatal file logging failure
    }

    return entry;
  }

  getRecent(limit = 150): AuditLogEntry[] {
    return this.entries.slice(0, Math.max(1, Math.min(limit, MAX_MEMORY_ENTRIES)));
  }

  clear(): void {
    this.entries = [];
    try {
      if (fs.existsSync(this.logPath)) fs.unlinkSync(this.logPath);
    } catch {
      // ignore
    }
  }
}
