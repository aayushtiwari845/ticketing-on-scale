import { mkdirSync, writeFileSync } from 'node:fs';
import { signer } from '../deploy/issuer/tokens.mjs';

const count = Number(process.argv[2] || 12000);
const lifetime = Number(process.argv[3] || 28800);
if (!Number.isSafeInteger(count) || count < 100 || count > 12000 ||
    !Number.isSafeInteger(lifetime) || lifetime < 60 || lifetime > 86400) {
  throw new Error('Usage: node scripts/credentials.mjs [100..12000] [60..86400 seconds]');
}
const token = signer();
mkdirSync('.local', { recursive: true });
const identities = Array.from({ length: count }, (_, i) => {
  const subject = 'synthetic-' + (i + 1);
  return { subject, token: token(subject, lifetime) };
});
writeFileSync('.local/credentials.json', JSON.stringify(identities), { mode: 0o600 });
