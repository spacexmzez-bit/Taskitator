// Phase 7.16.2: generates the VAPID key pair for background (push) notifications. Run once: node tools/vapid-keygen.mjs
//   1. Store the PRIVATE key as a Worker secret: npx wrangler secret put VAPID_PRIVATE_JWK  (paste the one-line JSON). Never commit it.
//   2. Optional: set VAPID_SUBJECT (a mailto: or https: contact) in wrangler.toml [vars]; the default is the app's URL.
// The public key is derived from the secret and served by GET /notify/key, so nothing else needs editing.
// Until the secret is set, background notifications stay off; notifications while Taskitator is open still work.
import { webcrypto } from 'node:crypto';
const { privateKey } = await webcrypto.subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, true, ['sign', 'verify']);
const jwk = await webcrypto.subtle.exportKey('jwk', privateKey);
console.log('PRIVATE (Worker secret VAPID_PRIVATE_JWK, never commit):');
console.log(JSON.stringify({ kty: jwk.kty, crv: jwk.crv, x: jwk.x, y: jwk.y, d: jwk.d }));
