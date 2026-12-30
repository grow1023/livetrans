import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = fileURLToPath(new URL('..', import.meta.url));
const CERT_DIR = join(ROOT, '.certs');
const KEY_PATH = join(CERT_DIR, 'localhost-key.pem');
const CERT_PATH = join(CERT_DIR, 'localhost.pem');

mkdirSync(CERT_DIR, { recursive: true });

if (!existsSync(KEY_PATH) || !existsSync(CERT_PATH)) {
  execFileSync(
    'openssl',
    [
      'req',
      '-x509',
      '-newkey',
      'rsa:2048',
      '-sha256',
      '-days',
      '365',
      '-nodes',
      '-keyout',
      KEY_PATH,
      '-out',
      CERT_PATH,
      '-subj',
      '/CN=localhost',
      '-addext',
      'subjectAltName=DNS:localhost,IP:127.0.0.1',
    ],
    { stdio: 'inherit' },
  );
  console.log(`Generated self-signed dev cert at ${CERT_DIR}`);
} else {
  console.log(`Dev cert already exists at ${CERT_DIR}`);
}
