/**
 * Tests for stealth key derivation, ECDH, recipientHash computation, and
 * deterministic ephemeral key derivation.
 */

import { describe, it, expect } from "vitest"
import { HDKey } from "@scure/bip32"
import { secp256k1 } from "@noble/curves/secp256k1"
import { bytesToHex } from "@noble/hashes/utils"
import { keccak_256 } from "@noble/hashes/sha3"
import {
  deriveResolverKeys,
  deriveBaseRecoveryKeys,
  generateStealthDeposit,
  generateDeterministicRecoveryAddress,
  deriveRecoveryPrivateKey,
  identifyDeposit,
  recoverSalt,
  computeRecipientHash,
  extractResolverKeyNode,
  generateDeterministicEphemeralKey,
  scanStealthDeposits,
} from "../src/stealth.js"
import { computeRecipientHash as hashComputeRecipientHash } from "../src/hash.js"
import { computeSalt } from "../src/create2.js"
import { AztecAddress } from "@aztec/aztec.js/addresses"

const TEST_SECRET_KEY = 0x1234567890abcdef1234567890abcdef1234567890abcdef1234567890abcdefn
const TEST_PORTAL = "0x1234567890abcdef1234567890abcdef12345678" as `0x${string}`
const TEST_RECIPIENT =
  "0x00000000000000000000000000000000000000000000000000000000deadbeef" as `0x${string}`
const TEST_CHAIN_ID = 31337n

describe("Resolver Key Derivation", () => {
  it("derives deterministic keys from the same secret", () => {
    const keys1 = deriveResolverKeys(TEST_SECRET_KEY)
    const keys2 = deriveResolverKeys(TEST_SECRET_KEY)

    expect(keys1.resolverPrivateKey).toBe(keys2.resolverPrivateKey)
    expect(keys1.resolverPublicKey).toBe(keys2.resolverPublicKey)
  })

  it("derives different keys from different secrets", () => {
    const keys1 = deriveResolverKeys(TEST_SECRET_KEY)
    const keys2 = deriveResolverKeys(TEST_SECRET_KEY + 1n)

    expect(keys1.resolverPrivateKey).not.toBe(keys2.resolverPrivateKey)
    expect(keys1.resolverPublicKey).not.toBe(keys2.resolverPublicKey)
  })

  it("public key is compressed (33 bytes = 66 hex chars + 0x prefix)", () => {
    const keys = deriveResolverKeys(TEST_SECRET_KEY)
    expect(keys.resolverPublicKey).toMatch(/^0x[0-9a-f]{66}$/)
  })

  it("accepts hex string input", () => {
    const hexKey = `0x${TEST_SECRET_KEY.toString(16).padStart(64, "0")}` as `0x${string}`
    const keysFromBigint = deriveResolverKeys(TEST_SECRET_KEY)
    const keysFromHex = deriveResolverKeys(hexKey)
    expect(keysFromBigint.resolverPrivateKey).toBe(keysFromHex.resolverPrivateKey)
  })
})

describe("ECDH shared secret (salt)", () => {
  it("sender and recipient derive the same shared secret", () => {
    const recipientKeys = deriveResolverKeys(TEST_SECRET_KEY)

    const deposit = generateStealthDeposit(
      recipientKeys.resolverPublicKey,
      TEST_RECIPIENT,
      0n,
      TEST_PORTAL,
      TEST_CHAIN_ID,
    )

    const recovered = recoverSalt(recipientKeys.resolverPrivateKey, deposit.ephemeralPublicKey)

    expect(recovered).toBe(deposit.salt)
  })

  it("different ephemeral keys produce different salts and recipientHashes", () => {
    const recipientKeys = deriveResolverKeys(TEST_SECRET_KEY)

    const deposit1 = generateStealthDeposit(
      recipientKeys.resolverPublicKey,
      TEST_RECIPIENT,
      0n,
      TEST_PORTAL,
      TEST_CHAIN_ID,
    )

    const deposit2 = generateStealthDeposit(
      recipientKeys.resolverPublicKey,
      TEST_RECIPIENT,
      1n,
      TEST_PORTAL,
      TEST_CHAIN_ID,
    )

    expect(deposit1.ephemeralPublicKey).not.toBe(deposit2.ephemeralPublicKey)
    expect(deposit1.salt).not.toBe(deposit2.salt)
    expect(deposit1.recipientHash).not.toBe(deposit2.recipientHash)
  })
})

describe("recipientHash", () => {
  // recipient_hash signature matches the oxide shape:
  // `(sharedSecret, recipient, portal, l1ChainId)`. Nonce doesn't feed the
  // on-chain commitment; per-deposit uniqueness comes from sharedSecret freshness.
  const SAMPLE_RECIPIENT = AztecAddress.fromString(TEST_RECIPIENT)

  it("stealth.ts and hash.ts produce the same recipientHash", () => {
    const sharedSecret = 0xfeedfacecafebeefn

    const hash1 = computeStealthRecipientHash(
      sharedSecret,
      SAMPLE_RECIPIENT,
      TEST_PORTAL,
      TEST_CHAIN_ID,
    )
    const hash2 = hashComputeStealthRecipientHash(
      sharedSecret,
      SAMPLE_RECIPIENT,
      TEST_PORTAL,
      TEST_CHAIN_ID,
    )

    expect(hash1).toBe(hash2)
  })

  it("different shared secrets produce different hashes", () => {
    const hash1 = computeStealthRecipientHash(0x1111n, SAMPLE_RECIPIENT, TEST_PORTAL, TEST_CHAIN_ID)
    const hash2 = computeStealthRecipientHash(0x2222n, SAMPLE_RECIPIENT, TEST_PORTAL, TEST_CHAIN_ID)

    expect(hash1).not.toBe(hash2)
  })

  it("output is a valid Field (starts with 0x00)", () => {
    const hash = computeStealthRecipientHash(
      0xdeadbeefn,
      SAMPLE_RECIPIENT,
      TEST_PORTAL,
      TEST_CHAIN_ID,
    )

    // sha256ToField truncates the top byte to ensure < 2^254
    expect(hash).toMatch(/^0x00/)
  })
})

describe("Deposit Identification", () => {
  it("identifyDeposit returns true for the correct recipient", () => {
    const recipientKeys = deriveResolverKeys(TEST_SECRET_KEY)
    const nonce = 0n

    const deposit = generateStealthDeposit(
      recipientKeys.resolverPublicKey,
      TEST_RECIPIENT,
      nonce,
      TEST_PORTAL,
      TEST_CHAIN_ID,
    )

    const isForMe = identifyDeposit(
      recipientKeys.resolverPrivateKey,
      TEST_RECIPIENT,
      deposit.ephemeralPublicKey,
      deposit.recipientHash,
      TEST_PORTAL,
      TEST_CHAIN_ID,
    )

    expect(isForMe).toBe(true)
  })

  it("identifyDeposit returns false for wrong recipient", () => {
    const recipientKeys = deriveResolverKeys(TEST_SECRET_KEY)
    const wrongKeys = deriveResolverKeys(TEST_SECRET_KEY + 1n)
    const nonce = 0n

    const deposit = generateStealthDeposit(
      recipientKeys.resolverPublicKey,
      TEST_RECIPIENT,
      nonce,
      TEST_PORTAL,
      TEST_CHAIN_ID,
    )

    const isForMe = identifyDeposit(
      wrongKeys.resolverPrivateKey,
      TEST_RECIPIENT,
      deposit.ephemeralPublicKey,
      deposit.recipientHash,
      TEST_PORTAL,
      TEST_CHAIN_ID,
    )

    expect(isForMe).toBe(false)
  })
})

describe("CREATE2 Salt Computation", () => {
  it("computeSalt is deterministic", () => {
    const recipientHash =
      "0x1234567890abcdef1234567890abcdef1234567890abcdef1234567890abcdef" as `0x${string}`
    const recoveryAddress = "0x1234567890abcdef1234567890abcdef12345678" as `0x${string}`
    const tokenAddress = "0xaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa" as `0x${string}`

    const salt1 = computeSalt(recipientHash, recoveryAddress, tokenAddress)
    const salt2 = computeSalt(recipientHash, recoveryAddress, tokenAddress)

    expect(salt1).toBe(salt2)
  })

  it("different recipientHash produces different salt", () => {
    const recoveryAddress = "0x1234567890abcdef1234567890abcdef12345678" as `0x${string}`
    const tokenAddress = "0xaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa" as `0x${string}`

    const salt1 = computeSalt(
      "0x1111111111111111111111111111111111111111111111111111111111111111" as `0x${string}`,
      recoveryAddress,
      tokenAddress,
    )
    const salt2 = computeSalt(
      "0x2222222222222222222222222222222222222222222222222222222222222222" as `0x${string}`,
      recoveryAddress,
      tokenAddress,
    )

    expect(salt1).not.toBe(salt2)
  })

  it("different recovery addresses produce different salts", () => {
    const recipientHash =
      "0x1234567890abcdef1234567890abcdef1234567890abcdef1234567890abcdef" as `0x${string}`
    const tokenAddress = "0xaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa" as `0x${string}`

    const saltA = computeSalt(
      recipientHash,
      "0x1111111111111111111111111111111111111111" as `0x${string}`,
      tokenAddress,
    )
    const saltB = computeSalt(
      recipientHash,
      "0x2222222222222222222222222222222222222222" as `0x${string}`,
      tokenAddress,
    )

    expect(saltA).not.toBe(saltB)
  })
})

describe("Full Stealth Flow", () => {
  it("end-to-end: generate deposit, identify, recover salt, recompute hash", () => {
    const recipientKeys = deriveResolverKeys(TEST_SECRET_KEY)
    const nonce = 7n

    const deposit = generateStealthDeposit(
      recipientKeys.resolverPublicKey,
      TEST_RECIPIENT,
      nonce,
      TEST_PORTAL,
      TEST_CHAIN_ID,
    )

    expect(deposit.ephemeralPrivateKey).toBeGreaterThan(0n)
    expect(deposit.ephemeralPublicKey).toBeTruthy()
    expect(deposit.salt).toBeGreaterThan(0n)
    expect(deposit.recipientHash).toBeTruthy()

    const isForMe = identifyDeposit(
      recipientKeys.resolverPrivateKey,
      TEST_RECIPIENT,
      deposit.ephemeralPublicKey,
      deposit.recipientHash,
      TEST_PORTAL,
      TEST_CHAIN_ID,
    )
    expect(isForMe).toBe(true)

    // Recipient recovers shared secret
    const recovered = recoverSharedSecret(
      recipientKeys.spendingPrivateKey,
      deposit.ephemeralPublicKey,
    )
    expect(recovered).toBe(deposit.sharedSecret)

    // Verify tag matches
    const recomputedTag = computeStealthTag(recovered, TEST_RECIPIENT)
    expect(recomputedTag).toBe(deposit.stealthTag)

    // Verify recipientHash matches (recompute via the new oxide-shaped signature)
    const recomputedHash = computeStealthRecipientHash(
      recovered,
      AztecAddress.fromString(TEST_RECIPIENT),
      TEST_PORTAL,
      TEST_CHAIN_ID,
    )
    expect(recomputedHash).toBe(deposit.recipientHash)
  })
})

describe("Deterministic Ephemeral Keys", () => {
  it("same resolverKeyNode + nonce produces the same ephemeral key", () => {
    const keys = deriveResolverKeys(TEST_SECRET_KEY)
    const node = extractResolverKeyNode(keys.resolverPrivateKey)

    const deposit1 = generateStealthDeposit(
      keys.resolverPublicKey,
      TEST_RECIPIENT,
      0n,
      TEST_PORTAL,
      TEST_CHAIN_ID,
      node,
    )

    const deposit2 = generateStealthDeposit(
      keys.resolverPublicKey,
      TEST_RECIPIENT,
      0n,
      TEST_PORTAL,
      TEST_CHAIN_ID,
      node,
    )

    expect(deposit1.ephemeralPrivateKey).toBe(deposit2.ephemeralPrivateKey)
    expect(deposit1.ephemeralPublicKey).toBe(deposit2.ephemeralPublicKey)
    expect(deposit1.salt).toBe(deposit2.salt)
    expect(deposit1.recipientHash).toBe(deposit2.recipientHash)
  })

  it("different nonces produce different ephemeral keys and recipientHashes", () => {
    const keys = deriveResolverKeys(TEST_SECRET_KEY)
    const node = extractResolverKeyNode(keys.resolverPrivateKey)

    const deposit0 = generateStealthDeposit(
      keys.resolverPublicKey,
      TEST_RECIPIENT,
      0n,
      TEST_PORTAL,
      TEST_CHAIN_ID,
      node,
    )

    const deposit1 = generateStealthDeposit(
      keys.resolverPublicKey,
      TEST_RECIPIENT,
      1n,
      TEST_PORTAL,
      TEST_CHAIN_ID,
      node,
    )

    expect(deposit0.ephemeralPrivateKey).not.toBe(deposit1.ephemeralPrivateKey)
    expect(deposit0.ephemeralPublicKey).not.toBe(deposit1.ephemeralPublicKey)
    expect(deposit0.recipientHash).not.toBe(deposit1.recipientHash)
  })

  it("backward compatibility: generateStealthDeposit without resolverKeyNode still works (random)", () => {
    const keys = deriveResolverKeys(TEST_SECRET_KEY)

    const deposit1 = generateStealthDeposit(
      keys.resolverPublicKey,
      TEST_RECIPIENT,
      0n,
      TEST_PORTAL,
      TEST_CHAIN_ID,
    )

    const deposit2 = generateStealthDeposit(
      keys.resolverPublicKey,
      TEST_RECIPIENT,
      0n,
      TEST_PORTAL,
      TEST_CHAIN_ID,
    )

    expect(deposit1.ephemeralPrivateKey).not.toBe(deposit2.ephemeralPrivateKey)
    expect(deposit1.ephemeralPublicKey).not.toBe(deposit2.ephemeralPublicKey)
  })

  it("serialization round-trip: xpriv -> HDKey.fromExtendedKey -> same ephemeral keys", () => {
    const keys = deriveResolverKeys(TEST_SECRET_KEY)
    const node = extractResolverKeyNode(keys.resolverPrivateKey)

    const xpriv = node.privateExtendedKey
    const restored = HDKey.fromExtendedKey(xpriv)

    const key1 = generateDeterministicEphemeralKey(node, 42n, TEST_CHAIN_ID)
    const key2 = generateDeterministicEphemeralKey(restored, 42n, TEST_CHAIN_ID)

    expect(key1).toBe(key2)
  })

  it("deterministic deposit is identifiable by recipient", () => {
    const keys = deriveResolverKeys(TEST_SECRET_KEY)
    const node = extractResolverKeyNode(keys.resolverPrivateKey)
    const nonce = 5n

    const deposit = generateStealthDeposit(
      keys.resolverPublicKey,
      TEST_RECIPIENT,
      nonce,
      TEST_PORTAL,
      TEST_CHAIN_ID,
      node,
    )

    const isForMe = identifyDeposit(
      keys.resolverPrivateKey,
      TEST_RECIPIENT,
      deposit.ephemeralPublicKey,
      deposit.recipientHash,
      TEST_PORTAL,
      TEST_CHAIN_ID,
    )

    expect(isForMe).toBe(true)
  })
})

describe("Stealth Deposit Recovery (scanStealthDeposits)", () => {
  it("scanStealthDeposits re-derives the same addresses as individual generateStealthDeposit calls", () => {
    const keys = deriveResolverKeys(TEST_SECRET_KEY)
    const node = extractResolverKeyNode(keys.resolverPrivateKey)

    const individualDeposits = []
    for (let nonce = 0n; nonce < 5n; nonce++) {
      individualDeposits.push(
        generateStealthDeposit(
          keys.resolverPublicKey,
          TEST_RECIPIENT,
          nonce,
          TEST_PORTAL,
          TEST_CHAIN_ID,
          node,
        ),
      )
    }

    const scanned = scanStealthDeposits(
      TEST_SECRET_KEY,
      TEST_RECIPIENT,
      TEST_PORTAL,
      TEST_CHAIN_ID,
      0n,
      5n,
    )

    expect(scanned).toHaveLength(5)

    for (let i = 0; i < 5; i++) {
      expect(scanned[i].nonce).toBe(BigInt(i))
      expect(scanned[i].ephemeralPublicKey).toBe(individualDeposits[i].ephemeralPublicKey)
      expect(scanned[i].salt).toBe(individualDeposits[i].salt)
      expect(scanned[i].recipientHash).toBe(individualDeposits[i].recipientHash)
    }
  })

  it("scanStealthDeposits returns empty for empty range", () => {
    const scanned = scanStealthDeposits(
      TEST_SECRET_KEY,
      TEST_RECIPIENT,
      TEST_PORTAL,
      TEST_CHAIN_ID,
      5n,
      5n,
    )

    expect(scanned).toHaveLength(0)
  })
})

describe("Base Recovery Keys (Scalar Indexing)", () => {
  it("derives deterministic keys from the same secret", () => {
    const keys1 = deriveBaseRecoveryKeys(TEST_SECRET_KEY)
    const keys2 = deriveBaseRecoveryKeys(TEST_SECRET_KEY)

    expect(keys1.baseRecoveryPrivateKey).toBe(keys2.baseRecoveryPrivateKey)
    expect(keys1.baseRecoveryPublicKey).toBe(keys2.baseRecoveryPublicKey)
  })

  it("derives different keys from different secrets", () => {
    const keys1 = deriveBaseRecoveryKeys(TEST_SECRET_KEY)
    const keys2 = deriveBaseRecoveryKeys(TEST_SECRET_KEY + 1n)

    expect(keys1.baseRecoveryPrivateKey).not.toBe(keys2.baseRecoveryPrivateKey)
    expect(keys1.baseRecoveryPublicKey).not.toBe(keys2.baseRecoveryPublicKey)
  })

  it("base recovery key is different from the resolver key", () => {
    const resolverKeys = deriveResolverKeys(TEST_SECRET_KEY)
    const recoveryKeys = deriveBaseRecoveryKeys(TEST_SECRET_KEY)

    expect(recoveryKeys.baseRecoveryPrivateKey).not.toBe(resolverKeys.resolverPrivateKey)
    expect(recoveryKeys.baseRecoveryPublicKey).not.toBe(resolverKeys.resolverPublicKey)
  })
})

describe("Scalar-Indexed Recovery Addresses", () => {
  it("same base pubkey + nonce produces the same address", () => {
    const keys = deriveBaseRecoveryKeys(TEST_SECRET_KEY)
    const addr1 = generateDeterministicRecoveryAddress(keys.baseRecoveryPublicKey, 0n)
    const addr2 = generateDeterministicRecoveryAddress(keys.baseRecoveryPublicKey, 0n)

    expect(addr1).toBe(addr2)
  })

  it("different nonces produce different addresses", () => {
    const keys = deriveBaseRecoveryKeys(TEST_SECRET_KEY)
    const addr0 = generateDeterministicRecoveryAddress(keys.baseRecoveryPublicKey, 0n)
    const addr1 = generateDeterministicRecoveryAddress(keys.baseRecoveryPublicKey, 1n)

    expect(addr0).not.toBe(addr1)
  })

  it("deriveRecoveryPrivateKey produces a key that matches the public address", () => {
    const keys = deriveBaseRecoveryKeys(TEST_SECRET_KEY)

    for (const nonce of [0n, 1n, 5n, 100n]) {
      const expectedAddress = generateDeterministicRecoveryAddress(
        keys.baseRecoveryPublicKey,
        nonce,
      )
      const privKey = deriveRecoveryPrivateKey(keys.baseRecoveryPrivateKey, nonce)

      const pubKey = secp256k1.getPublicKey(privKey, false)
      const pubKeyWithoutPrefix = pubKey.slice(1)
      const hash = keccak_256(pubKeyWithoutPrefix)
      const derivedAddress = `0x${bytesToHex(hash.slice(12))}`

      expect(derivedAddress.toLowerCase()).toBe(expectedAddress.toLowerCase())
    }
  })
})
