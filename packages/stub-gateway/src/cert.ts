import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { chmodSync, existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { createSecureContext, type SecureContext } from 'node:tls';

export interface CertificateAuthority {
  certPath: string;
  keyPath: string;
}

function runOpenssl(args: string[], opensslBin: string): void {
  execFileSync(opensslBin, args, { stdio: 'pipe', timeout: 15000 });
}

/** Creates (or loads) a local test CA used to terminate TLS for mocked external hosts. */
export function ensureCertificateAuthority(
  dir: string,
  opensslBin = 'openssl',
): CertificateAuthority {
  mkdirSync(dir, { recursive: true });
  const certPath = join(dir, 'ca.pem');
  const keyPath = join(dir, 'ca-key.pem');
  if (!existsSync(certPath) || !existsSync(keyPath)) {
    const tmpCert = join(dir, 'ca.tmp.pem');
    const tmpKey = join(dir, 'ca-key.tmp.pem');
    runOpenssl(
      [
        'req',
        '-x509',
        '-newkey',
        'rsa:2048',
        '-nodes',
        '-keyout',
        tmpKey,
        '-out',
        tmpCert,
        '-days',
        '3650',
        '-subj',
        '/CN=TestMind Test CA/O=TestMind',
        '-addext',
        'basicConstraints=critical,CA:TRUE',
        '-addext',
        'keyUsage=critical,keyCertSign,cRLSign',
      ],
      opensslBin,
    );
    renameSync(tmpKey, keyPath);
    renameSync(tmpCert, certPath);
    chmodSync(keyPath, 0o600);
    chmodSync(certPath, 0o644);
  }
  return { certPath, keyPath };
}

/** Issues and caches a leaf certificate for a mocked host, signed by the local CA. */
export class CertificateIssuer {
  private readonly contexts = new Map<string, SecureContext>();

  constructor(
    private readonly ca: CertificateAuthority,
    private readonly workDir: string,
    private readonly opensslBin = 'openssl',
  ) {
    mkdirSync(workDir, { recursive: true });
  }

  /** Ensures a leaf certificate exists for the host and returns its PEM contents. */
  getKeyCert(host: string): { key: Buffer; cert: Buffer } {
    const key = host.toLowerCase();
    this.ensureLeafFiles(key);
    const safe = key.replace(/[^a-z0-9.-]/g, '_').slice(0, 80);
    const hash = createHash('sha256').update(key).digest('hex').slice(0, 10);
    const base = join(this.workDir, `${safe}-${hash}`);
    return {
      key: readFileSync(`${base}.key.pem`),
      cert: readFileSync(`${base}.pem`),
    };
  }

  private ensureLeafFiles(key: string): void {
    const safe = key.replace(/[^a-z0-9.-]/g, '_').slice(0, 80);
    const hash = createHash('sha256').update(key).digest('hex').slice(0, 10);
    const base = join(this.workDir, `${safe}-${hash}`);
    const keyPath = `${base}.key.pem`;
    const csrPath = `${base}.csr.pem`;
    const certPath = `${base}.pem`;
    const extPath = `${base}.ext.cnf`;
    if (!existsSync(certPath) || !existsSync(keyPath)) {
      writeFileSync(
        extPath,
        [
          'basicConstraints=CA:FALSE',
          'keyUsage=digitalSignature,keyEncipherment',
          'extendedKeyUsage=serverAuth',
          `subjectAltName=DNS:${key}`,
          '',
        ].join('\n'),
      );
      runOpenssl(
        [
          'req',
          '-new',
          '-newkey',
          'rsa:2048',
          '-nodes',
          '-keyout',
          keyPath,
          '-out',
          csrPath,
          '-subj',
          `/CN=${key}`,
        ],
        this.opensslBin,
      );
      runOpenssl(
        [
          'x509',
          '-req',
          '-in',
          csrPath,
          '-CA',
          this.ca.certPath,
          '-CAkey',
          this.ca.keyPath,
          '-CAcreateserial',
          '-out',
          certPath,
          '-days',
          '365',
          '-extfile',
          extPath,
        ],
        this.opensslBin,
      );
      chmodSync(keyPath, 0o600);
    }
  }

  getContext(host: string): SecureContext {
    const key = host.toLowerCase();
    const cached = this.contexts.get(key);
    if (cached) return cached;
    this.ensureLeafFiles(key);
    const safe = key.replace(/[^a-z0-9.-]/g, '_').slice(0, 80);
    const hash = createHash('sha256').update(key).digest('hex').slice(0, 10);
    const base = join(this.workDir, `${safe}-${hash}`);
    const context = createSecureContext({
      key: readFileSync(`${base}.key.pem`),
      cert: readFileSync(`${base}.pem`),
    });
    this.contexts.set(key, context);
    return context;
  }
}
