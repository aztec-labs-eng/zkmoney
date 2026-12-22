import { randomBytes } from 'node:crypto';
import { createRequire } from 'node:module';

const requireCjs = createRequire(import.meta.url);

export const secp256k1: typeof import('secp256k1') = requireCjs('secp256k1/bindings.js');

secp256k1.contextRandomize(randomBytes(32));
