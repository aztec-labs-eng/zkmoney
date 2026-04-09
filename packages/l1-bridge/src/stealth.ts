/**
 * Stealth Address Key Derivation and ECDH
 *
 * Provides stealth key derivation from Aztec secret keys and ECDH-based
 * stealth tag computation for unlinkable deposits.
 *
 * Privacy model:
 * - Each deposit uses a fresh ephemeral key
 * - ECDH shared secret is computed between ephemeral key and recipient's spending key
 * - stealthTag = sha256ToField(sharedSecret || recipient) — unique per deposit
 * - Only the recipient (with spending private key) can derive the shared secret
 * - An L1 observer cannot link deposits to the same recipient
 */

import { bytesToHex, hexToBytes } from "@noble/hashes/utils"
import { keccak_256 } from "@noble/hashes/sha3"
import { HDKey } from "@scure/bip32"

import {
  computeStealthTag as _computeStealthTag,
  computeStealthRecipientHash as _computeStealthRecipientHash,
} from "./hash.js"
import { sha256 } from "@aztec/foundation/crypto/sha256"
import { secp256k1 } from "@noble/curves/secp256k1"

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
 * Refund base keypair for scalar-indexed refund addresses
 */
export interface RefundBaseKeys {
  /** Base private key (secp256k1 scalar) — user-side only, never shared */
  refundBasePrivateKey: bigint
  /** Base public key (compressed, 33 bytes hex) — shared with gateway at registration */
  refundBasePublicKey: `0x${string}`
}

/**
 * Stealth keypair derived from an Aztec secret key
 */
export interface StealthKeys {
  /** Spending private key (secp256k1 scalar) */
  spendingPrivateKey: bigint
  /** Spending public key (compressed, 33 bytes hex) */
  spendingPublicKey: `0x${string}`
  /** Viewing private key (secp256k1 scalar) — reserved for future scanning optimization */
  viewingPrivateKey: bigint
  /** Viewing public key (compressed, 33 bytes hex) */
  viewingPublicKey: `0x${string}`
}

/**
 * Result of scanning stealth deposits for self-recovery
 */
export interface ScannedStealthDeposit {
  nonce: bigint
  ephemeralPublicKey: `0x${string}`
  sharedSecret: bigint
  stealthTag: `0x${string}`
  recipientHash: `0x${string}`
}

/**
 * Result of generating stealth deposit parameters
 */
export interface StealthDepositParams {
  /** Ephemeral private key (needed by sender to prove ownership, not shared) */
  ephemeralPrivateKey: bigint
  /** Ephemeral public key (shared publicly for recipient scanning) */
  ephemeralPublicKey: `0x${string}`
  /** ECDH shared secret */
  sharedSecret: bigint
  /** Stealth tag — sha256ToField(sharedSecret || recipient) */
  stealthTag: `0x${string}`
  /** Recipient hash using stealth tag */
  recipientHash: `0x${string}`
}

/**
 * Derive stealth keypairs from an Aztec secret key.
 *
 * Uses domain-separated SHA-256 to derive secp256k1 scalars:
 *   spendingKey = sha256("OBSIDION_STEALTH_SPENDING:" || secretKey) mod n
 *   viewingKey  = sha256("OBSIDION_STEALTH_VIEWING:"  || secretKey) mod n
 *
 * @param secretKey The Aztec secret key (as hex string or bigint)
 * @returns Stealth spending and viewing keypairs
 */
export function deriveStealthKeys(secretKey: bigint | `0x${string}`): StealthKeys {
  const secretBytes =
    typeof secretKey === "bigint"
      ? bigIntToBytes32(secretKey)
      : hexToBytes((secretKey as string).slice(2).padStart(64, "0"))

  // Derive spending key
  const spendingPreimage = new Uint8Array([
    ...new TextEncoder().encode("OBSIDION_STEALTH_SPENDING:"),
    ...secretBytes,
  ])
  const spendingHash = sha256(Buffer.from(spendingPreimage))
  const spendingPrivateKey = bytesToBigInt(spendingHash) % CURVE_ORDER
  if (spendingPrivateKey === 0n) {
    throw new Error("Invalid spending key derivation (zero)")
  }

  // Derive viewing key
  const viewingPreimage = new Uint8Array([
    ...new TextEncoder().encode("OBSIDION_STEALTH_VIEWING:"),
    ...secretBytes,
  ])
  const viewingHash = sha256(Buffer.from(viewingPreimage))
  const viewingPrivateKey = bytesToBigInt(viewingHash) % CURVE_ORDER
  if (viewingPrivateKey === 0n) {
    throw new Error("Invalid viewing key derivation (zero)")
  }

  const spendingPublicKey =
    `0x${bytesToHex(secp256k1.getPublicKey(spendingPrivateKey, true))}` as `0x${string}`
  const viewingPublicKey =
    `0x${bytesToHex(secp256k1.getPublicKey(viewingPrivateKey, true))}` as `0x${string}`

  return {
    spendingPrivateKey,
    spendingPublicKey,
    viewingPrivateKey,
    viewingPublicKey,
  }
}

/**
 * Derive a refund base keypair from an Aztec secret key.
 *
 * The base public key is shared with the gateway at registration. The gateway
 * can compute refund addresses (base_pubkey * index) but cannot derive the
 * private keys needed to spend from them — only the user (who holds the
 * base private key) can do that.
 *
 * @param secretKey The Aztec secret key (as hex string or bigint)
 * @returns Refund base keypair
 */
export function deriveRefundBaseKeys(secretKey: bigint | `0x${string}`): RefundBaseKeys {
  const secretBytes =
    typeof secretKey === "bigint"
      ? bigIntToBytes32(secretKey)
      : hexToBytes((secretKey as string).slice(2).padStart(64, "0"))

  const preimage = new Uint8Array([
    ...new TextEncoder().encode("OBSIDION_STEALTH_REFUND_BASE:"),
    ...secretBytes,
  ])
  const hash = sha256(Buffer.from(preimage))
  const refundBasePrivateKey = bytesToBigInt(hash) % CURVE_ORDER
  if (refundBasePrivateKey === 0n) {
    throw new Error("Invalid refund base key derivation (zero)")
  }

  const refundBasePublicKey =
    `0x${bytesToHex(secp256k1.getPublicKey(refundBasePrivateKey, true))}` as `0x${string}`

  return { refundBasePrivateKey, refundBasePublicKey }
}

/**
 * Extract a shareable HD viewing key node from a viewing private key.
 *
 * The returned HDKey can be serialized via `.privateExtendedKey` (xpriv string)
 * and shared with a gateway for deterministic stealth address generation.
 * The gateway can generate ephemeral keys but cannot spend funds.
 *
 * Path: m/5564'/{node}'
 *
 * @param viewingPrivateKey The viewing private key (from deriveStealthKeys)
 * @param node Node index for the derivation path (default 0)
 * @returns An HDKey that can derive deterministic ephemeral keys
 */
export function extractViewingKeyNode(viewingPrivateKey: bigint, node = 0): HDKey {
  const viewingKeyBytes = bigIntToBytes32(viewingPrivateKey)
  const master = HDKey.fromMasterSeed(viewingKeyBytes)
  return master.derive(`m/5564'/${node}'`)
}

/**
 * Generate a deterministic ephemeral private key from an HD viewing key node.
 *
 * Uses ENSIP-11 coin type encoding and splits large nonces for BIP-32 compliance.
 * Path: m/coinTypePart1'/coinTypePart2'/0'/parentNonce'/childNonce'
 *
 * @param viewingKeyNode HD node from extractViewingKeyNode
 * @param nonce Sequential deposit nonce
 * @param chainId L1 chain ID
 * @returns Ephemeral private key as bigint
 */
export function generateDeterministicEphemeralKey(
  viewingKeyNode: HDKey,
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

  const derived = viewingKeyNode.derive(
    `m/${coinTypePart1}'/${coinTypePart2}'/${STEALTH_PURPOSE.DEPOSIT}'/${parentNonce}'/${childNonce}'`,
  )

  if (!derived.privateKey) {
    throw new Error("Failed to derive ephemeral key")
  }

  return bytesToBigInt(derived.privateKey)
}

/**
 * Generate a deterministic refund address using scalar indexing.
 *
 * Computes refund_address = address_of(refundBasePublicKey * (nonce + 2)).
 * The offset of 2 avoids the identity point (0) and trivial base point (1).
 *
 * The gateway can compute these addresses (it knows the public key and nonce)
 * but cannot derive the private keys — only the user (who holds the
 * refundBasePrivateKey) can compute refund_privkey = base_privkey * (nonce + 2).
 *
 * @param refundBasePublicKey Compressed secp256k1 public key (from deriveRefundBaseKeys)
 * @param nonce Sequential deposit nonce
 * @returns Ethereum address for the refund key at this nonce
 */
export function generateDeterministicRefundAddress(
  refundBasePublicKey: `0x${string}`,
  nonce: bigint,
): `0x${string}` {
  const index = nonce + 2n
  const basePoint = secp256k1.ProjectivePoint.fromHex((refundBasePublicKey as string).slice(2))
  const stealthPoint = basePoint.multiply(index)

  // Derive Ethereum address: uncompressed pubkey → keccak256 → last 20 bytes
  const uncompressed = stealthPoint.toRawBytes(false)
  // Skip the 0x04 prefix byte (uncompressed marker)
  const pubKeyWithoutPrefix = uncompressed.slice(1)
  const hash = keccak_256(pubKeyWithoutPrefix)
  const addressBytes = hash.slice(12)
  return `0x${bytesToHex(addressBytes)}` as `0x${string}`
}

/**
 * Derive the private key for a refund address at a given nonce.
 *
 * refund_privkey = base_privkey * (nonce + 2) mod n
 *
 * Only the user (who holds refundBasePrivateKey) can call this.
 * The resulting key can sign transactions from the refund address
 * to call recover() on a StealthDeposit contract.
 *
 * @param refundBasePrivateKey The base private key (from deriveRefundBaseKeys)
 * @param nonce The deposit nonce
 * @returns The private key for the refund address at this nonce
 */
export function deriveRefundPrivateKey(refundBasePrivateKey: bigint, nonce: bigint): bigint {
  const index = nonce + 2n
  return (refundBasePrivateKey * index) % CURVE_ORDER
}

/**
 * Generate stealth deposit parameters for a recipient.
 *
 * Called by the sender to produce an unlinkable deposit:
 * 1. Generate ephemeral keypair (deterministic if viewingKeyNode provided, random otherwise)
 * 2. Compute ECDH shared secret with recipient's spending public key
 * 3. Derive stealth tag from shared secret and recipient address
 *
 * @param recipientSpendingPubKey Recipient's spending public key (compressed hex)
 * @param recipient The L2 recipient's Aztec address (hex)
 * @param nonce Deposit nonce (unique per deposit)
 * @param portalAddress The L1 portal address
 * @param chainId The L1 chain ID
 * @param viewingKeyNode Optional HD node for deterministic ephemeral key derivation
 * @returns Stealth deposit parameters including ephemeral keys and recipientHash
 */
export function generateStealthDeposit(
  recipientSpendingPubKey: `0x${string}`,
  recipient: `0x${string}`,
  nonce: bigint,
  portalAddress: `0x${string}`,
  chainId: bigint,
  viewingKeyNode?: HDKey,
): StealthDepositParams {
  // Generate ephemeral keypair — deterministic if viewingKeyNode provided
  const ephemeralPrivateKey = viewingKeyNode
    ? generateDeterministicEphemeralKey(viewingKeyNode, nonce, chainId)
    : generateEphemeralKey()
  const ephemeralPublicKey =
    `0x${bytesToHex(secp256k1.getPublicKey(ephemeralPrivateKey, true))}` as `0x${string}`

  // Compute ECDH shared secret
  const sharedSecret = computeSharedSecret(ephemeralPrivateKey, recipientSpendingPubKey)

  // Compute stealth tag
  const stealthTag = computeStealthTag(sharedSecret, recipient)

  // Compute recipient hash using stealth tag (replaces raw recipient)
  const recipientHash = computeStealthRecipientHash(portalAddress, stealthTag, nonce, chainId)

  return {
    ephemeralPrivateKey,
    ephemeralPublicKey,
    sharedSecret,
    stealthTag,
    recipientHash,
  }
}

/**
 * Scan a range of nonces to recover stealth deposit addresses.
 *
 * Re-derives every stealth address for the given nonce range using the
 * user's secret key. The caller can then compute CREATE2 addresses from
 * the returned recipientHashes and check on-chain for deposits.
 *
 * @param secretKey The Aztec secret key
 * @param recipient The L2 recipient's Aztec address (hex)
 * @param portalAddress The L1 portal address
 * @param chainId The L1 chain ID
 * @param fromNonce Start of nonce range (inclusive)
 * @param toNonce End of nonce range (exclusive)
 * @returns Array of scanned stealth deposits
 */
export function scanStealthDeposits(
  secretKey: bigint | `0x${string}`,
  recipient: `0x${string}`,
  portalAddress: `0x${string}`,
  chainId: bigint,
  fromNonce: bigint,
  toNonce: bigint,
): ScannedStealthDeposit[] {
  const keys = deriveStealthKeys(secretKey)
  const viewingKeyNode = extractViewingKeyNode(keys.viewingPrivateKey)

  const results: ScannedStealthDeposit[] = []

  for (let nonce = fromNonce; nonce < toNonce; nonce++) {
    const deposit = generateStealthDeposit(
      keys.spendingPublicKey,
      recipient,
      nonce,
      portalAddress,
      chainId,
      viewingKeyNode,
    )

    results.push({
      nonce,
      ephemeralPublicKey: deposit.ephemeralPublicKey,
      sharedSecret: deposit.sharedSecret,
      stealthTag: deposit.stealthTag,
      recipientHash: deposit.recipientHash,
    })
  }

  return results
}

/**
 * Check if a deposit is intended for a given recipient.
 *
 * The recipient derives the shared secret from their spending key and the
 * ephemeral public key, then checks if the resulting stealth tag matches.
 *
 * @param spendingPrivateKey Recipient's spending private key
 * @param myAddress Recipient's Aztec address (hex)
 * @param ephemeralPubKey Ephemeral public key from the deposit
 * @param stealthTag Stealth tag from the deposit
 * @returns True if this deposit is for the given recipient
 */
export function identifyDeposit(
  spendingPrivateKey: bigint,
  myAddress: `0x${string}`,
  ephemeralPubKey: `0x${string}`,
  stealthTag: `0x${string}`,
): boolean {
  const sharedSecret = computeSharedSecret(spendingPrivateKey, ephemeralPubKey)
  const expectedTag = computeStealthTag(sharedSecret, myAddress)
  return expectedTag === stealthTag
}

/**
 * Recover the shared secret for an L2 claim.
 *
 * @param spendingPrivateKey Recipient's spending private key
 * @param ephemeralPubKey Ephemeral public key from the deposit
 * @returns The shared secret (needed for L2 stealth claim)
 */
export function recoverSharedSecret(
  spendingPrivateKey: bigint,
  ephemeralPubKey: `0x${string}`,
): bigint {
  return computeSharedSecret(spendingPrivateKey, ephemeralPubKey)
}

// ── Internal Helpers ─────────────────────────────────────────────────────────

/**
 * Compute ECDH shared secret between a private key and a public key.
 * Returns the x-coordinate of the shared point as a bigint.
 */
function computeSharedSecret(privateKey: bigint, publicKey: `0x${string}`): bigint {
  const pubKeyBytes = hexToBytes((publicKey as string).slice(2))
  const sharedPoint = secp256k1.getSharedSecret(privateKey, pubKeyBytes, true)
  // shared secret = x-coordinate (bytes 1..33 of compressed point)
  return bytesToBigInt(sharedPoint.slice(1, 33))
}

// Re-export hash functions from hash.ts (canonical implementations)
export const computeStealthTag = _computeStealthTag
export const computeStealthRecipientHash = _computeStealthRecipientHash

/**
 * Generate a random ephemeral private key for secp256k1
 */
function generateEphemeralKey(): bigint {
  const privKey = secp256k1.utils.randomPrivateKey()
  return bytesToBigInt(privKey)
}

/**
 * Convert a bigint to a 32-byte big-endian Uint8Array
 */
export function bigIntToBytes32(value: bigint): Uint8Array {
  return bigIntToBytes(value, 32)
}

/**
 * Convert a bigint to a byte array (big-endian)
 */
function bigIntToBytes(value: bigint, length: number): Uint8Array {
  const bytes = new Uint8Array(length)
  let remaining = value
  for (let i = length - 1; i >= 0; i--) {
    bytes[i] = Number(remaining & 0xffn)
    remaining >>= 8n
  }
  return bytes
}

/**
 * Convert a byte array to a bigint (big-endian)
 */
function bytesToBigInt(bytes: Uint8Array): bigint {
  let result = 0n
  for (const byte of bytes) {
    result = (result << 8n) | BigInt(byte)
  }
  return result
}
