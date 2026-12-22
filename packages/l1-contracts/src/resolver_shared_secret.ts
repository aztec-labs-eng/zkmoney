/**
 * The resolver shared secret: the one secret an account shares with its resolver operator. The wallet seals it to the
 * operator's MLKEM1024-P384 key in the browser, and the operator's gateway opens it and hashes it into every salt it
 * issues for the account. internal-docs/oxide-periphery/resolver-shared-secret.md defines each value here.
 */
import { poseidon2HashWithSeparator } from "@aztec-labs/foundation/crypto/poseidon"
import { Fr } from "@aztec-labs/foundation/curves/bn254"
import {
  DOM_SEP__RESOLVER_SHARED_SECRET_SALT,
  DOM_SEP__RESOLVER_SHARED_SECRET_COMMITMENT,
  MAX_NONCE,
} from "@obsidion/core/constants"
import { KEM_MLKEM1024_P384 as NOBLE_MLKEM1024_P384 } from "@panva/hpke-noble"
import * as HPKE from "hpke"
import {
  type Address,
  type Hex,
  bytesToHex,
  concat,
  hexToBytes,
  isAddress,
  numberToBytes,
} from "viem"

/** The handover layout's version byte. It names the suite and the layout below. */
export const RESOLVER_SHARED_SECRET_HANDOVER_VERSION = 1
/** An operator's public key: the ML-KEM-1024 key, then the uncompressed P-384 point. */
export const OPERATOR_PUBLIC_KEY_BYTES = 1665
/** An operator's private key: the seed that both halves of its MLKEM1024-P384 key expand from. */
export const OPERATOR_PRIVATE_KEY_BYTES = 32
const ENCAPSULATED_KEY_BYTES = 1665
// The 32-byte shared secret and the 16-byte AES-256-GCM tag.
const CIPHERTEXT_BYTES = 48
/** A handover: the version byte, the KEM's encapsulated key, then the ciphertext of the shared secret and its tag. */
export const RESOLVER_SHARED_SECRET_HANDOVER_BYTES = 1 + ENCAPSULATED_KEY_BYTES + CIPHERTEXT_BYTES
const AAD = new TextEncoder().encode("zkmoney/resolver-shared-secret/v1")

/** What a handover is bound to. Only the context that sealed a handover opens it. */
export interface ResolverSharedSecretContext {
  chainId: bigint
  registry: Address
  account: Address
  operator: Address
}

/** An operator's key pair, serialized. */
export interface OperatorKeyPair {
  privateKey: Uint8Array
  publicKey: Uint8Array
}

/** HPKE base mode with MLKEM1024-P384, HKDF-SHA384 and AES-256-GCM, with the given implementation of the KEM. */
function suite(kem: HPKE.KEMFactory): HPKE.CipherSuite {
  return new HPKE.CipherSuite(kem, HPKE.KDF_HKDF_SHA384, HPKE.AEAD_AES_256_GCM)
}

/** The KEM that seals: `@noble/post-quantum` underneath, so it runs in every browser. */
export const BROWSER_MLKEM1024_P384: HPKE.KEMFactory = NOBLE_MLKEM1024_P384
/** The KEM that opens: the runtime's native MLKEM1024-P384, so the operator's key stays out of JS arithmetic. */
export const NATIVE_MLKEM1024_P384: HPKE.KEMFactory = HPKE.KEM_MLKEM1024_P384

/** The HPKE `info`: the chain id (32 bytes), then the registry, the account and the operator (20 bytes each). */
export function resolverSharedSecretInfo(context: ResolverSharedSecretContext): Uint8Array {
  const addresses = [context.registry, context.account, context.operator]
  if (!addresses.every((address) => isAddress(address, { strict: false }))) {
    throw new Error("a resolver shared secret context holds an address that is not one")
  }
  return concat([
    numberToBytes(context.chainId, { size: 32 }),
    ...addresses.map((address) => hexToBytes(address)),
  ])
}

const accountField = (account: Address) => new Fr(BigInt(account))

/** The commitment to an account's shared secret that the account's record holds. */
export async function deriveSharedSecretCommitment(
  sharedSecret: Fr,
  account: Address,
): Promise<Fr> {
  return poseidon2HashWithSeparator(
    [sharedSecret, accountField(account)],
    DOM_SEP__RESOLVER_SHARED_SECRET_COMMITMENT,
  )
}

/** The salt of the SIPA the operator's resolver issues for an account at a day and nonce. */
export async function deriveSharedSecretSalt(
  sharedSecret: Fr,
  account: Address,
  day: number,
  nonce: number,
): Promise<Fr> {
  if (!Number.isInteger(day) || day < 0 || day > 0xffffffff)
    throw new Error(`day is not a u32: ${day}`)
  if (!Number.isInteger(nonce) || nonce < 0 || nonce >= MAX_NONCE) {
    throw new Error(`nonce out of range: ${nonce}`)
  }
  return poseidon2HashWithSeparator(
    [sharedSecret, accountField(account), new Fr(BigInt(day)), new Fr(BigInt(nonce))],
    DOM_SEP__RESOLVER_SHARED_SECRET_SALT,
  )
}

/** Seals an account's shared secret to its operator's public key. Each call draws fresh randomness. */
export async function sealResolverSharedSecret(
  operatorKey: Uint8Array,
  sharedSecret: Fr,
  context: ResolverSharedSecretContext,
): Promise<Hex> {
  if (operatorKey.length !== OPERATOR_PUBLIC_KEY_BYTES) {
    throw new Error(
      `an operator public key is ${OPERATOR_PUBLIC_KEY_BYTES} bytes, got ${operatorKey.length}`,
    )
  }
  const sender = suite(BROWSER_MLKEM1024_P384)
  const { encapsulatedSecret, ciphertext } = await sender.Seal(
    await sender.DeserializePublicKey(operatorKey),
    sharedSecret.toBuffer(),
    { info: resolverSharedSecretInfo(context), aad: AAD },
  )
  if (
    encapsulatedSecret.length !== ENCAPSULATED_KEY_BYTES ||
    ciphertext.length !== CIPHERTEXT_BYTES
  ) {
    throw new Error("HPKE returned an output of an unexpected size")
  }
  return bytesToHex(
    concat([
      Uint8Array.of(RESOLVER_SHARED_SECRET_HANDOVER_VERSION),
      encapsulatedSecret,
      ciphertext,
    ]),
  )
}

/**
 * Opens a handover with the operator's private key. It throws when the handover has the wrong length or version, or
 * was not sealed to this key under this context.
 */
export async function openResolverSharedSecret(
  privateKey: HPKE.Key,
  handover: Hex | Uint8Array,
  context: ResolverSharedSecretContext,
  kem: HPKE.KEMFactory = NATIVE_MLKEM1024_P384,
): Promise<Fr> {
  const bytes = typeof handover === "string" ? hexToBytes(handover) : handover
  if (bytes.length !== RESOLVER_SHARED_SECRET_HANDOVER_BYTES) {
    throw new Error(
      `a handover is ${RESOLVER_SHARED_SECRET_HANDOVER_BYTES} bytes, got ${bytes.length}`,
    )
  }
  if (bytes[0] !== RESOLVER_SHARED_SECRET_HANDOVER_VERSION)
    throw new Error(`unknown handover version ${bytes[0]}`)
  const plaintext = await suite(kem).Open(
    privateKey,
    bytes.subarray(1, 1 + ENCAPSULATED_KEY_BYTES),
    bytes.subarray(1 + ENCAPSULATED_KEY_BYTES),
    { info: resolverSharedSecretInfo(context), aad: AAD },
  )
  return Fr.fromBuffer(Buffer.from(plaintext))
}

/** Imports an operator's private key for {@link openResolverSharedSecret}, as a non-extractable key. */
export async function importOperatorPrivateKey(
  privateKey: Uint8Array,
  kem: HPKE.KEMFactory = NATIVE_MLKEM1024_P384,
): Promise<HPKE.Key> {
  if (privateKey.length !== OPERATOR_PRIVATE_KEY_BYTES) {
    throw new Error(
      `an operator private key is ${OPERATOR_PRIVATE_KEY_BYTES} bytes, got ${privateKey.length}`,
    )
  }
  return suite(kem).DeserializePrivateKey(privateKey, false)
}

/** Generates an operator's key pair with the runtime's native MLKEM1024-P384. */
export async function generateOperatorKeyPair(): Promise<OperatorKeyPair> {
  const native = suite(NATIVE_MLKEM1024_P384)
  const { privateKey, publicKey } = await native.GenerateKeyPair(true)
  return {
    privateKey: await native.SerializePrivateKey(privateKey),
    publicKey: await native.SerializePublicKey(publicKey),
  }
}
