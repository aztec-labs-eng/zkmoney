import { createHash } from 'node:crypto';

import { poseidon2HashWithSeparator } from '@aztec-labs/foundation/crypto/poseidon';
import { Fr } from '@aztec-labs/foundation/curves/bn254';
import * as HPKE from 'hpke';
import { type Address, type Hex, bytesToHex, concat, hexToBytes, numberToBytes } from 'viem';

import { OPERATOR_PUBLIC_KEY_BYTES } from './operator_key.js';

// The shared secret commitment and the handover of @obsidion/l1-contracts/resolver_shared_secret.js, for the names smoke's test
// registration. This package cannot import that module (internal-docs/conventions/package-graph.md), so
// test_resolver_shared_secret checks these against its vectors. internal-docs/oxide-periphery/resolver-shared-secret.md defines both.

export type ResolverSharedSecretContext = { chainId: bigint; registry: Address; account: Address; operator: Address };

const HANDOVER_VERSION = 1;
const AAD = new TextEncoder().encode('zkmoney/resolver-shared-secret/v1');

// A separator is the first four bytes of the SHA-256 of its name, read big-endian.
const separator = (name: string) => createHash('sha256').update(name).digest().readUInt32BE(0);

// The HPKE `info`: the chain id (32 bytes), then the registry, the account and the operator (20 bytes each).
function info(context: ResolverSharedSecretContext): Uint8Array {
  return concat([
    numberToBytes(context.chainId, { size: 32 }),
    hexToBytes(context.registry),
    hexToBytes(context.account),
    hexToBytes(context.operator),
  ]);
}

/** The commitment to an account's shared secret that the account's record holds. */
export async function resolverSharedSecretCommitment(sharedSecret: Fr, account: Address): Promise<Hex> {
  const commitment = await poseidon2HashWithSeparator(
    [sharedSecret, new Fr(BigInt(account))],
    separator('ZKMONEY_RESOLVER_SHARED_SECRET_COMMITMENT'),
  );
  return commitment.toString() as Hex;
}

/** Seals an account's shared secret to its operator's public key: the version byte, the encapsulated key, the shared secret. */
export async function sealResolverSharedSecret(
  publicKey: Hex,
  sharedSecret: Fr,
  context: ResolverSharedSecretContext,
): Promise<Hex> {
  const key = hexToBytes(publicKey);
  if (key.length !== OPERATOR_PUBLIC_KEY_BYTES) {
    throw new Error(`an operator public key is ${OPERATOR_PUBLIC_KEY_BYTES} bytes, got ${key.length}`);
  }
  // HPKE base mode with the runtime's native MLKEM1024-P384, HKDF-SHA384 and AES-256-GCM.
  const suite = new HPKE.CipherSuite(HPKE.KEM_MLKEM1024_P384, HPKE.KDF_HKDF_SHA384, HPKE.AEAD_AES_256_GCM);
  const { encapsulatedSecret, ciphertext } = await suite.Seal(
    await suite.DeserializePublicKey(key),
    sharedSecret.toBuffer(),
    {
      info: info(context),
      aad: AAD,
    },
  );
  return bytesToHex(concat([Uint8Array.of(HANDOVER_VERSION), encapsulatedSecret, ciphertext]));
}
