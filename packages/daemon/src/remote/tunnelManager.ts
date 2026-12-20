import { execFile, spawn, type ChildProcess } from 'node:child_process';
import fs from 'node:fs';

export class CloudflareTunnelManager {
  private proc: ChildProcess | null = null;
  private tunnelUrl: string | undefined;
  private lastError: string | undefined;

  isActive(): boolean {
    return Boolean(this.proc && !this.proc.killed);
  }

  getUrl(): string | undefined {
    return this.tunnelUrl;
  }

  getError(): string | undefined {
    return this.lastError;
  }

  detectBinary(configuredPath?: string): Promise<string | null> {
    const candidates = [
      configuredPath?.trim(),
      'C:\\Program Files (x86)\\cloudflared\\cloudflared.exe',
      'C:\\Program Files\\cloudflared\\cloudflared.exe',
    ].filter((c): c is string => Boolean(c));

    for (const c of candidates) {
      if (c.includes('\\') || c.includes('/')) {
        if (fs.existsSync(c)) return Promise.resolve(c);
      }
    }

    return new Promise((resolve) => {
      execFile('where', ['cloudflared'], { timeout: 2000, windowsHide: true }, (err, stdout) => {
        if (!err && stdout.trim()) {
          resolve(stdout.trim().split(/\r?\n/)[0]!.trim());
          return;
        }
        resolve(null);
      });
    });
  }

  async start(params: {
    binaryPath: string;
    localHttpsPort: number;
    namedToken?: string;
    customHostname?: string;
  }): Promise<{ url?: string }> {
    this.stop();
    this.lastError = undefined;
    this.tunnelUrl = undefined;

    const detected = await this.detectBinary(params.binaryPath);
    const exe = detected || params.binaryPath || 'cloudflared';

    const args = params.namedToken?.trim()
      ? ['tunnel', '--no-autoupdate', 'run', '--token', params.namedToken.trim()]
      : [
          'tunnel',
          '--no-autoupdate',
          '--url',
          `https://127.0.0.1:${params.localHttpsPort}`,
          '--no-tls-verify',
        ];

    const child = spawn(exe, args, {
      stdio: ['ignore', 'pipe', 'pipe'],
      windowsHide: true,
    });
    this.proc = child;

    if (params.namedToken?.trim() && params.customHostname?.trim()) {
      const clean = params.customHostname.trim().replace(/^https?:\/\//i, '');
      this.tunnelUrl = `https://${clean}`;
    }

    return new Promise((resolve, reject) => {
      let settled = false;
      const timer = setTimeout(() => {
        if (!settled) {
          settled = true;
          resolve({ url: this.tunnelUrl });
        }
      }, 10000);

      const inspectLine = (chunk: Buffer) => {
        const text = chunk.toString('utf8');
        const match = /(https:\/\/[a-z0-9-]+\.trycloudflare\.com)/i.exec(text);
        if (match?.[1]) {
          this.tunnelUrl = match[1];
          if (!settled) {
            settled = true;
            clearTimeout(timer);
            resolve({ url: this.tunnelUrl });
          }
        }
      };

      child.stdout?.on('data', inspectLine);
      child.stderr?.on('data', inspectLine);

      child.on('error', (err) => {
        this.lastError = `Failed to start cloudflared (${exe}): ${err.message}`;
        this.proc = null;
        if (!settled) {
          settled = true;
          clearTimeout(timer);
          reject(new Error(this.lastError));
        }
      });

      child.on('close', (code) => {
        if (this.proc === child) this.proc = null;
        if (code && code !== 0) {
          this.lastError = `cloudflared exited with code ${code}`;
        }
        if (!settled) {
          settled = true;
          clearTimeout(timer);
          if (this.lastError) reject(new Error(this.lastError));
          else resolve({ url: this.tunnelUrl });
        }
      });
    });
  }

  stop(): void {
    if (this.proc && !this.proc.killed) {
      try {
        this.proc.kill('SIGTERM');
      } catch {
        // ignore
      }
    }
    this.proc = null;
    this.tunnelUrl = undefined;
  }
}
