import { generateKeyPairSync } from 'node:crypto';
import { existsSync, mkdirSync, writeFileSync } from 'node:fs';

const dir = '.local/keys';
mkdirSync(dir, { recursive: true });
const privateExists = existsSync(dir + '/private.pem');
const publicExists = existsSync(dir + '/public.pem');
if (privateExists !== publicExists) throw new Error('Incomplete key pair in ' + dir);
if (!privateExists) {
  const { privateKey, publicKey } = generateKeyPairSync('rsa', {
    modulusLength: 2048,
    privateKeyEncoding: { type: 'pkcs8', format: 'pem' },
    publicKeyEncoding: { type: 'spki', format: 'pem' },
  });
  writeFileSync(dir + '/private.pem', privateKey, { flag: 'wx', mode: 0o600 });
  writeFileSync(dir + '/public.pem', publicKey, { flag: 'wx', mode: 0o644 });
}
