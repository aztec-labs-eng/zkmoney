/**
 * Stealth Address Key Derivation and ECDH
 *
 * Provides stealth key derivation from Aztec secret keys and ECDH-based
 * recipientHash computation for unlinkable deposits.
 *
 * Per-user keypairs (two total, per spec):
 *   - resolverKey       — used for ECDH (resolverPublicKey) and as the HD
 *                         master seed for deterministic ephemeral keys.
 *   - baseRecoveryKey   — used to derive per-deposit recovery addresses
 *                         (recoveryAddress = address_of(baseRecoveryPubKey * (nonce + 2))).
 *
 * Privacy model:
 *   - Each deposit uses a fresh ephemeral key derived from the resolver HD node.
 *   - ECDH shared secret (= `salt`) is computed between ephemeral key and
 *     recipient's resolver public key.
 *   - recipientHash = sha256ToField(DOMAIN | chainId | portal | recipient | salt | nonce)
 *     — unique per deposit. Only the recipient (with resolver private key) can
 *     re-derive `salt` and therefore reproduce the recipientHash.
 *   - An L1 observer cannot link deposits to the same recipient.
 */

import { bytesToHex, hexToBytes } from "@noble/hashes/utils"
import { keccak_256 } from "@noble/hashes/sha3"
import { HDKey } from "@scure/bip32"

import { computeRecipientHash as _computeRecipientHash } from "./hash.js"
import { sha256 } from "@aztec/foundation/crypto/sha256"
import { secp256k1 } from "@noble/curves/secp256k1"
import { Address, bytesToBigInt, getAddress, Hex } from "viem"
import { bigIntToBytes32 } from "./utils.js"
import { AztecAddress } from "@aztec/aztec.js/addresses"

/**
 * Purpose index for BIP-32 derivation of ephemeral deposit keys.
 */
export const STEALTH_PURPOSE = {
  /** Ephemeral deposit keys */
  DEPOSIT: 0,
} as const

// secp256k1 curve order
const CURVE_ORDER = 0xfffffffffffffffffffffffffffffffebaaedce6af48a03bbfd25e8cd0364141n

/**
 * Base recovery keypair for scalar-indexed recovery addresses
 */
export interface BaseRecoveryKeys {
  /** Base private key (secp256k1 scalar) — user-side only, never shared */
  baseRecoveryPrivateKey: bigint
  /** Base public key (compressed, 33 bytes hex) — shared with gateway at registration */
  baseRecoveryPublicKey: Hex
}

/**
 * Resolver keypair derived from an Aztec secret key.
 */
export interface ResolverKeys {
  /** Resolver private key (secp256k1 scalar) */
  resolverPrivateKey: bigint
  /** Resolver public key (compressed, 33 bytes hex) — used as ECDH peer key */
  resolverPublicKey: Hex
}

/**
 * Result of scanning stealth deposits for self-recovery
 */
export interface ScannedStealthDeposit {
  nonce: bigint
  ephemeralPublicKey: Hex
  /** ECDH shared secret (= `salt` in spec) */
  salt: bigint
  recipientHash: Hex
}

/**
 * Result of generating stealth deposit parameters
 */
export interface StealthDepositParams {
  /** Ephemeral private key (needed by sender to prove ownership, not shared) */
  ephemeralPrivateKey: bigint
  /** Ephemeral public key (shared publicly for recipient scanning) */
  ephemeralPublicKey: Hex
  /** ECDH shared secret — referred to as `salt` in the spec */
  salt: bigint
  /** Recipient hash baked into the L1 portal message */
  recipientHash: Hex
}

/**
 * Derive the resolver keypair from an Aztec secret key.
 *
 *   resolverKey = sha256("OBSIDION_STEALTH_RESOLVER:" || secretKey) mod n
 */
export function deriveResolverKeys(secretKey: bigint | Hex): ResolverKeys {
  const secretBytes =
    typeof secretKey === "bigint"
      ? bigIntToBytes32(secretKey)
      : hexToBytes((secretKey as string).slice(2).padStart(64, "0"))

  const preimage = new Uint8Array([
    ...new TextEncoder().encode("OBSIDION_STEALTH_RESOLVER:"),
    ...secretBytes,
  ])
  const hash = sha256(Buffer.from(preimage))
  const resolverPrivateKey = bytesToBigInt(hash) % CURVE_ORDER
  if (resolverPrivateKey === 0n) {
    throw new Error("Invalid resolver key derivation (zero)")
  }

  const resolverPublicKey =
    `0x${bytesToHex(secp256k1.getPublicKey(resolverPrivateKey, true))}` as Hex

  return { resolverPrivateKey, resolverPublicKey }
}

/**
 * Derive a base recovery keypair from an Aztec secret key.
 */
export function deriveBaseRecoveryKeys(secretKey: bigint | Hex): BaseRecoveryKeys {
  const secretBytes =
    typeof secretKey === "bigint"
      ? bigIntToBytes32(secretKey)
      : hexToBytes((secretKey as string).slice(2).padStart(64, "0"))

  const preimage = new Uint8Array([
    ...new TextEncoder().encode("OBSIDION_STEALTH_BASE_RECOVERY:"),
    ...secretBytes,
  ])
  const hash = sha256(Buffer.from(preimage))
  const baseRecoveryPrivateKey = bytesToBigInt(hash) % CURVE_ORDER
  if (baseRecoveryPrivateKey === 0n) {
    throw new Error("Invalid base recovery key derivation (zero)")
  }

  const baseRecoveryPublicKey =
    `0x${bytesToHex(secp256k1.getPublicKey(baseRecoveryPrivateKey, true))}` as Hex

  return { baseRecoveryPrivateKey, baseRecoveryPublicKey }
}

/**
 * Extract a shareable HD resolver key node from a resolver private key.
 * Path: m/5564'/{node}'
 */
export function extractResolverKeyNode(resolverPrivateKey: bigint, node = 0): HDKey {
  const resolverKeyBytes = bigIntToBytes32(resolverPrivateKey)
  const master = HDKey.fromMasterSeed(resolverKeyBytes)
  return master.derive(`m/5564'/${node}'`)
}

/**
 * Generate a deterministic ephemeral private key from an HD resolver key node.
 * Path: m/coinTypePart1'/coinTypePart2'/0'/parentNonce'/childNonce'
 */
export function generateDeterministicEphemeralKey(
  resolverKeyNode: HDKey,
  nonce: bigint,
  chainId: bigint,
): bigint {
  // ENSIP-11 coin type encoding: (0x80000000 | chainId) >>> 0
  const coinType = (0x80000000 | Number(chainId)) >>> 0

  // Split coinType into two 16-bit parts for BIP-32 path compliance (max 2^31-1)
  const coinTypePart1 = (coinType >>> 16) & 0xffff
  const coinTypePart2 = coinType & 0xffff

  // Split nonce into parentNonce/childNonce (handles nonces > 2^28)
  const CHILD_NONCE_BITS = 28n
  const CHILD_NONCE_MASK = (1n << CHILD_NONCE_BITS) - 1n
  const parentNonce = Number(nonce >> CHILD_NONCE_BITS)
  const childNonce = Number(nonce & CHILD_NONCE_MASK)

  const derived = resolverKeyNode.derive(
    `m/${coinTypePart1}'/${coinTypePart2}'/${STEALTH_PURPOSE.DEPOSIT}'/${parentNonce}'/${childNonce}'`,
  )

  if (!derived.privateKey) {
    throw new Error("Failed to derive ephemeral key")
  }

  return bytesToBigInt(derived.privateKey)
}

/**
 * Generate a deterministic recovery address using scalar indexing.
 *
 * recoveryAddress = address_of(baseRecoveryPublicKey * (nonce + 2))
 * The offset of 2 avoids the identity point (0) and trivial base point (1).
 */
export function generateDeterministicRecoveryAddress(
  baseRecoveryPublicKey: Hex,
  nonce: bigint,
): Address {
  const index = nonce + 2n
  const basePoint = secp256k1.ProjectivePoint.fromHex(baseRecoveryPublicKey.slice(2))
  const stealthPoint = basePoint.multiply(index)

  const uncompressed = stealthPoint.toRawBytes(false)
  const pubKeyWithoutPrefix = uncompressed.slice(1)
  const hash = keccak_256(pubKeyWithoutPrefix)
  const addressBytes = hash.slice(12)
  return getAddress(`0x${bytesToHex(addressBytes)}`)
}

/**
 * Derive the private key for a recovery address at a given nonce.
 *
 * recovery_privkey = base_privkey * (nonce + 2) mod n
 */
export function deriveRecoveryPrivateKey(
  baseRecoveryPrivateKey: bigint,
  nonce: bigint,
): bigint {
  const index = nonce + 2n
  return (baseRecoveryPrivateKey * index) % CURVE_ORDER
}

/**
 * Generate stealth deposit parameters for a recipient.
 *
 * 1. Generate ephemeral keypair (deterministic if resolverKeyNode provided, random otherwise)
 * 2. Compute ECDH shared secret (= salt) with recipient's resolver public key
 * 3. Compute recipientHash with (recipient, salt, nonce) embedded directly
 */
export function generateStealthDeposit(
  recipientResolverPubKey: Hex,
  recipient: AztecAddress,
  nonce: bigint,
  portalAddress: Address,
  chainId: bigint,
  resolverKeyNode?: HDKey,
): StealthDepositParams {
  const ephemeralPrivateKey = resolverKeyNode
    ? generateDeterministicEphemeralKey(resolverKeyNode, nonce, chainId)
    : generateEphemeralKey()
  const ephemeralPublicKey =
    `0x${bytesToHex(secp256k1.getPublicKey(ephemeralPrivateKey, true))}` as `0x${string}`

  // salt = ECDH shared secret
  const salt = computeSharedSecret(ephemeralPrivateKey, recipientResolverPubKey)

  // recipientHash binds (portal, recipient, salt). The gateway's per-resolution
  // nonce changes the HD ephemeral key and therefore the salt itself — no
  // explicit nonce in the hash is needed.
  const recipientHash = computeRecipientHash(portalAddress, recipient, salt, chainId)

  return {
    ephemeralPrivateKey,
    ephemeralPublicKey,
    salt,
    recipientHash,
  }
}

/**
 * Scan a range of nonces to recover stealth deposit addresses.
 */
export function scanStealthDeposits(
  secretKey: bigint | Hex,
  recipient: AztecAddress,
  portalAddress: Address,
  chainId: bigint,
  fromNonce: bigint,
  toNonce: bigint,
): ScannedStealthDeposit[] {
  const keys = deriveResolverKeys(secretKey)
  const resolverKeyNode = extractResolverKeyNode(keys.resolverPrivateKey)

  const results: ScannedStealthDeposit[] = []

  for (let nonce = fromNonce; nonce < toNonce; nonce++) {
    const deposit = generateStealthDeposit(
      keys.resolverPublicKey,
      recipient,
      nonce,
      portalAddress,
      chainId,
      resolverKeyNode,
    )

    results.push({
      nonce,
      ephemeralPublicKey: deposit.ephemeralPublicKey,
      salt: deposit.salt,
      recipientHash: deposit.recipientHash,
    })
  }

  return results
}

/**
 * Check if a deposit is intended for a given recipient.
 *
 * The recipient re-derives the salt from their resolver key and the deposit's
 * ephemeral public key, then checks if the resulting recipientHash matches.
 */
export function identifyDeposit(
  resolverPrivateKey: bigint,
  myAddress: AztecAddress,
  ephemeralPubKey: Hex,
  recipientHash: Hex,
  portalAddress: Address,
  chainId: bigint,
): boolean {
  const salt = computeSharedSecret(resolverPrivateKey, ephemeralPubKey)
  const expected = computeRecipientHash(portalAddress, myAddress, salt, chainId)
  return expected === recipientHash
}

/**
 * Recover the shared secret (salt) for an L2 claim.
 */
export function recoverSalt(resolverPrivateKey: bigint, ephemeralPubKey: Hex): bigint {
  return computeSharedSecret(resolverPrivateKey, ephemeralPubKey)
}

// ── Internal Helpers ─────────────────────────────────────────────────────────

function computeSharedSecret(privateKey: bigint, publicKey: Hex): bigint {
  const pubKeyBytes = hexToBytes(publicKey.slice(2))
  const sharedPoint = secp256k1.getSharedSecret(privateKey, pubKeyBytes, true)
  // shared secret = x-coordinate (bytes 1..33 of compressed point)
  return bytesToBigInt(sharedPoint.slice(1, 33))
}

// Re-export hash.ts canonical implementation
export const computeRecipientHash = _computeRecipientHash

function generateEphemeralKey(): bigint {
  const privKey = secp256k1.utils.randomPrivateKey()
  return bytesToBigInt(privKey)
}
