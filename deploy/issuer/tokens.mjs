import { readFileSync } from 'node:fs';
import { createPrivateKey, sign } from 'node:crypto';

const encode = value => Buffer.from(JSON.stringify(value)).toString('base64url');
const header = encode({ alg: 'RS256', typ: 'JWT' });

export function signer(path = process.env.JWT_PRIVATE_KEY || '.local/keys/private.pem') {
  const key = createPrivateKey(readFileSync(path));
  return (subject, lifetime = 3600) => {
    const now = Math.floor(Date.now() / 1000);
    const claims = encode({
      sub: subject, iss: 'urn:lastcall:local', aud: 'lastcall-api', iat: now, exp: now + lifetime,
    });
    const input = header + '.' + claims;
    return input + '.' + sign('RSA-SHA256', Buffer.from(input), key).toString('base64url');
  };
}
