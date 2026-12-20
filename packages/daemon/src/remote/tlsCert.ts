import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import selfsigned from 'selfsigned';
import { getDataDir } from '../config/paths.js';

export interface TlsCertificateBundle {
  certPem: string;
  keyPem: string;
  fingerprintSha256: string;
  expiresAt: string;
}

function getTlsDir(): string {
  const dir = path.join(getDataDir(), 'tls');
  fs.mkdirSync(dir, { recursive: true });
  return dir;
}

function extractCertMetadata(certPem: string): { fingerprintSha256: string; expiresAt: string } {
  const x509 = new crypto.X509Certificate(certPem);
  return {
    fingerprintSha256: x509.fingerprint256.toUpperCase(),
    expiresAt: new Date(x509.validTo).toISOString(),
  };
}

/**
 * Generates or loads the host's dedicated TLS certificate for the remote sharing HTTPS port.
 * The SHA-256 fingerprint is embedded into every one-time Invite Code so remote clients
 * strictly pin this exact certificate (preventing MITM attacks without needing a paid CA).
 */
export async function ensureTlsCertificate(
  publicHost?: string,
  forceRegenerate = false,
): Promise<TlsCertificateBundle> {
  const tlsDir = getTlsDir();
  const certPath = path.join(tlsDir, 'remote-server.crt');
  const keyPath = path.join(tlsDir, 'remote-server.key');

  if (!forceRegenerate && fs.existsSync(certPath) && fs.existsSync(keyPath)) {
    try {
      const certPem = fs.readFileSync(certPath, 'utf8');
      const keyPem = fs.readFileSync(keyPath, 'utf8');
      const meta = extractCertMetadata(certPem);
      if (new Date(meta.expiresAt).getTime() > Date.now() + 7 * 86400 * 1000) {
        return { certPem, keyPem, ...meta };
      }
    } catch {
      // Regenerate if unreadable or corrupted
    }
  }

  const altNames: Array<{ type: 2; value: string } | { type: 7; ip: string }> = [
    { type: 2, value: 'localhost' },
    { type: 7, ip: '127.0.0.1' },
  ];

  const cleanHost = publicHost?.trim().replace(/^https?:\/\//i, '').split(':')[0];
  if (cleanHost) {
    if (/^\d{1,3}(\.\d{1,3}){3}$/.test(cleanHost)) {
      altNames.push({ type: 7, ip: cleanHost });
    } else {
      altNames.push({ type: 2, value: cleanHost });
    }
  }

  const notAfterDate = new Date();
  notAfterDate.setFullYear(notAfterDate.getFullYear() + 10);

  const generated = await selfsigned.generate(
    [{ name: 'commonName', value: cleanHost || 'Minecraft Server Manager' }],
    {
      keySize: 2048,
      algorithm: 'sha256',
      notAfterDate,
      extensions: [
        { name: 'basicConstraints', cA: false },
        {
          name: 'keyUsage',
          digitalSignature: true,
          keyEncipherment: true,
        },
        {
          name: 'extKeyUsage',
          serverAuth: true,
        },
        {
          name: 'subjectAltName',
          altNames,
        },
      ],
    },
  );

  fs.writeFileSync(certPath, generated.cert, { encoding: 'utf8', mode: 0o600 });
  fs.writeFileSync(keyPath, generated.private, { encoding: 'utf8', mode: 0o600 });

  const meta = extractCertMetadata(generated.cert);
  return {
    certPem: generated.cert,
    keyPem: generated.private,
    ...meta,
  };
}
