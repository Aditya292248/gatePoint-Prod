import { createHash } from 'node:crypto';
import { hashes as edHashes } from '@noble/ed25519';
import { generateEd25519KeyPair } from './dist/src/crypto.js';

// Patch noble to use Node's sha512
edHashes.sha512 = (message) => {
  const hash = createHash('sha512');
  if (Array.isArray(message)) {
    for (const chunk of message) hash.update(chunk);
  } else {
    hash.update(message);
  }
  return new Uint8Array(hash.digest());
};

const { privateKeyB64Url, publicKeyB64Url } = await generateEd25519KeyPair();
console.log('AGENT_PRIVATE_KEY_B64URL=', privateKeyB64Url);
console.log('AGENT_PUBLIC_KEY_B64URL=', publicKeyB64Url);
