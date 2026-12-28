import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { chmodSync, existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { createSecureContext, type SecureContext } from 'node:tls';

export interface CertificateAuthority {
  certPath: string;
  keyPath: string;
}

export interface LeafCertificatePaths {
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

function leafBaseName(host: string): string {
  const safe = host
    .toLowerCase()
    .replace(/[^a-z0-9.-]/g, '_')
    .slice(0, 80);
  const hash = createHash('sha256').update(host.toLowerCase()).digest('hex').slice(0, 10);
  return `${safe}-${hash}`;
}

/**
 * Issues (or reuses) a leaf certificate for a mocked host signed by the local CA.
 * Requires openssl; call from the host so containers do not need the binary.
 */
export function issueLeafCertificateFiles(
  ca: CertificateAuthority,
  host: string,
  workDir: string,
  opensslBin = 'openssl',
): LeafCertificatePaths {
  mkdirSync(workDir, { recursive: true });
  const key = host.toLowerCase();
  const base = join(workDir, leafBaseName(key));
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
      opensslBin,
    );
    runOpenssl(
      [
        'x509',
        '-req',
        '-in',
        csrPath,
        '-CA',
        ca.certPath,
        '-CAkey',
        ca.keyPath,
        '-CAcreateserial',
        '-out',
        certPath,
        '-days',
        '365',
        '-extfile',
        extPath,
      ],
      opensslBin,
    );
    chmodSync(keyPath, 0o600);
  }
  return { certPath, keyPath };
}

export interface PreloadedCertificate {
  key: string;
  cert: string;
}

/**
 * Issues and caches leaf certificates for mocked hosts. Certificates can be preloaded
 * (issued on the host) so the gateway container does not require openssl.
 */
export class CertificateIssuer {
  private readonly contexts = new Map<string, SecureContext>();
  private readonly preloaded = new Map<string, PreloadedCertificate>();

  constructor(
    private readonly ca: CertificateAuthority,
    private readonly workDir: string,
    private readonly opensslBin = 'openssl',
    preloaded: Record<string, PreloadedCertificate> = {},
  ) {
    mkdirSync(workDir, { recursive: true });
    for (const [host, entry] of Object.entries(preloaded)) {
      this.preloaded.set(host.toLowerCase(), entry);
    }
  }

  /** Ensures a leaf certificate exists for the host and returns its PEM contents. */
  getKeyCert(host: string): { key: Buffer; cert: Buffer } {
    const key = host.toLowerCase();
    const preloaded = this.preloaded.get(key);
    if (preloaded) {
      return { key: Buffer.from(preloaded.key), cert: Buffer.from(preloaded.cert) };
    }
    const paths = issueLeafCertificateFiles(this.ca, key, this.workDir, this.opensslBin);
    return {
      key: readFileSync(paths.keyPath),
      cert: readFileSync(paths.certPath),
    };
  }

  getContext(host: string): SecureContext {
    const key = host.toLowerCase();
    const cached = this.contexts.get(key);
    if (cached) return cached;
    const { key: keyPem, cert } = this.getKeyCert(key);
    const context = createSecureContext({ key: keyPem, cert });
    this.contexts.set(key, context);
    return context;
  }
}
