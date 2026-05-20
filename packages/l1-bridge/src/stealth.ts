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
import { Address, bytesToBigInt, getAddress, hashTypedData, Hex } from "viem"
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

// ── Signed Recovery (EIP-712) ────────────────────────────────────────────────

/**
 * ETH sentinel for the unified `Recover` typed message: `asset == address(0)`
 * means the StealthDeposit will sweep ETH instead of an ERC20.
 */
export const RECOVER_ETH_ASSET = "0x0000000000000000000000000000000000000000" as const

export interface RecoverSigParams {
  /** Address of the deployed StealthDeposit contract. */
  contractAddress: Address
  /** L1 chain id the contract was deployed to. */
  chainId: bigint
  /** ERC20 to recover, or `RECOVER_ETH_ASSET` for ETH. */
  asset: Address
  /** Amount of `asset` to send to `destination`. */
  amount: bigint
  /** Recipient of the recovered funds. */
  destination: Address
  /** Expected next nonce on the deposit (current `nonce` + 1). */
  expectedNonce: bigint
}

const RECOVER_DOMAIN_NAME = "ObsidionStealthDeposit"
const RECOVER_DOMAIN_VERSION = "1"

const RECOVER_TYPES = {
  Recover: [
    { name: "asset", type: "address" },
    { name: "amount", type: "uint256" },
    { name: "destination", type: "address" },
    { name: "nonce", type: "uint64" },
  ],
} as const

/**
 * Compute the EIP-712 digest a StealthDeposit will check inside
 * `recoverWithSig`. Equivalent to calling `recoverDigest(...)` on-chain — used
 * for off-chain signing and for parity assertions in tests.
 */
export function recoverTypedDataHash(params: RecoverSigParams): Hex {
  return hashTypedData({
    domain: {
      name: RECOVER_DOMAIN_NAME,
      version: RECOVER_DOMAIN_VERSION,
      chainId: Number(params.chainId),
      verifyingContract: params.contractAddress,
    },
    types: RECOVER_TYPES,
    primaryType: "Recover",
    message: {
      asset: params.asset,
      amount: params.amount,
      destination: params.destination,
      nonce: params.expectedNonce,
    },
  })
}

/**
 * Sign a unified Recover message with the per-deposit recovery private key.
 * Produces the 65-byte secp256k1 signature (`r || s || v`) that
 * `StealthDeposit.recoverWithSig` expects.
 *
 * The recovery key for a given deposit is `deriveRecoveryPrivateKey(
 * baseRecoveryPrivateKey, nonce)`, where `nonce` is the gateway's
 * per-resolution scalar index — NOT the StealthDeposit's per-contract nonce.
 */
export function signRecover(
  recoveryPrivateKey: bigint,
  params: RecoverSigParams,
): Hex {
  const digest = recoverTypedDataHash(params)
  return signDigest(recoveryPrivateKey, digest)
}

/**
 * Low-level: sign an arbitrary 32-byte digest with secp256k1 and return the
 * canonical 65-byte Ethereum signature (`r || s || v`, v ∈ {27, 28}).
 */
export function signDigest(privateKey: bigint, digest: Hex): Hex {
  const digestBytes = hexToBytes(digest.slice(2))
  if (digestBytes.length !== 32) throw new Error("digest must be 32 bytes")

  const sig = secp256k1.sign(digestBytes, bigIntToBytes32(privateKey), { lowS: true })
  if (sig.recovery === undefined) throw new Error("missing recovery id")

  const r = bigIntToBytes32(sig.r)
  const s = bigIntToBytes32(sig.s)
  const v = new Uint8Array([sig.recovery + 27])

  const out = new Uint8Array(65)
  out.set(r, 0)
  out.set(s, 32)
  out.set(v, 64)
  return `0x${bytesToHex(out)}` as Hex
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
