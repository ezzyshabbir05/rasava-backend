import { generateEd25519KeypairB64 } from '../src/lib/station/crypto.ts';

const { privB64, pubB64 } = generateEd25519KeypairB64();
console.log('# Generated Ed25519 license signing keypair — keep PRIVATE key secret!');
console.log('LICENSE_SIGNING_KID=rasava-ed25519-v1');
console.log(`LICENSE_SIGNING_KEY_B64=${privB64}`);
console.log('# Public key (embed in pos-desktop/bridge/src/lease.rs):');
console.log(`LICENSE_PUBLIC_KEY_B64=${pubB64}`);
