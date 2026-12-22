import { type Hex, bytesToHex, hexToBytes, sha256 } from 'viem';

// An operator's key is an MLKEM1024-P384 key pair (internal-docs/oxide-periphery/resolver-shared-secret.md). Its private key is
// the 32-byte seed that the gateway holds in the `circuit-key` secret, and its public key is what the operator's
// entry publishes. Both come from the runtime's native WebCrypto, as in @obsidion/l1-contracts/resolver_shared_secret.js,
// which this package cannot import (internal-docs/conventions/package-graph.md).

export const OPERATOR_PRIVATE_KEY_BYTES = 32;
export const OPERATOR_PUBLIC_KEY_BYTES = 1665;
export const operatorPrivateKeyPattern = /^0x[0-9a-fA-F]{64}$/;
export const publicKeyPattern = new RegExp(`^0x[0-9a-f]{${2 * OPERATOR_PUBLIC_KEY_BYTES}}$`);

export type OperatorKey = { privateKey: Hex; publicKey: Hex; publicKeyHash: Hex };

const algorithm = { name: 'MLKEM1024-P384' };
// The WebCrypto methods and formats of ML-KEM that the TypeScript DOM types do not declare yet.
type KemFormat = 'raw-seed' | 'raw-public';
type KemUsage = 'encapsulateBits' | 'decapsulateBits';
type KemSubtle = {
  generateKey(algorithm: object, extractable: boolean, usages: KemUsage[]): Promise<CryptoKeyPair>;
  importKey(
    format: KemFormat,
    key: Uint8Array,
    algorithm: object,
    extractable: boolean,
    usages: KemUsage[],
  ): Promise<CryptoKey>;
  exportKey(format: KemFormat, key: CryptoKey): Promise<ArrayBuffer>;
  getPublicKey(key: CryptoKey, usages: KemUsage[]): Promise<CryptoKey>;
};

function kemSubtle(): KemSubtle {
  const subtleCrypto = SubtleCrypto as { supports?: (operation: string, algorithm: string) => boolean };
  if (!subtleCrypto.supports?.('importKey', algorithm.name)) {
    throw new Error(`Node ${process.versions.node} has no native MLKEM1024-P384; run Node 24.22 or later`);
  }
  return crypto.subtle as unknown as KemSubtle;
}

async function fromPublicKey(subtle: KemSubtle, privateKey: Hex, key: CryptoKey): Promise<OperatorKey> {
  const publicKey = bytesToHex(new Uint8Array(await subtle.exportKey('raw-public', key)));
  return { privateKey, publicKey, publicKeyHash: sha256(publicKey) };
}

/** The value of an operator's `retired-circuit-keys` secret: a JSON array of its retired private keys, newest first. */
export function parseRetiredKeys(value: string): Hex[] {
  let keys: unknown;
  try {
    keys = JSON.parse(value);
  } catch {
    throw new Error('retired operator keys must be JSON');
  }
  if (!Array.isArray(keys) || !keys.every(key => typeof key === 'string' && operatorPrivateKeyPattern.test(key))) {
    throw new Error(`retired operator keys must be an array of ${OPERATOR_PRIVATE_KEY_BYTES}-byte 0x-hex keys`);
  }
  return keys.map(key => key.toLowerCase() as Hex);
}

/** A new operator key. */
export async function generateOperatorKey(): Promise<OperatorKey> {
  const subtle = kemSubtle();
  const pair = await subtle.generateKey(algorithm, true, ['encapsulateBits', 'decapsulateBits']);
  const privateKey = bytesToHex(new Uint8Array(await subtle.exportKey('raw-seed', pair.privateKey)));
  return fromPublicKey(subtle, privateKey, pair.publicKey);
}

/** The operator key whose private key is `privateKey`. */
export async function operatorKey(privateKey: string): Promise<OperatorKey> {
  if (!operatorPrivateKeyPattern.test(privateKey)) {
    throw new Error(`an operator private key is ${OPERATOR_PRIVATE_KEY_BYTES} bytes of 0x-hex`);
  }
  const subtle = kemSubtle();
  const key = await subtle.importKey('raw-seed', hexToBytes(privateKey as Hex), algorithm, false, ['decapsulateBits']);
  return fromPublicKey(subtle, privateKey.toLowerCase() as Hex, await subtle.getPublicKey(key, ['encapsulateBits']));
}

// new_operator_key: prints a new operator key. The private key goes in the operator's `circuit-key` secret.
export async function newOperatorKey(args: string[]): Promise<void> {
  if (args.length !== 0) throw new Error('usage: new_operator_key');
  console.log(JSON.stringify(await generateOperatorKey(), null, 2));
}
