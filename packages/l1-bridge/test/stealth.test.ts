/**
 * Tests for stealth key derivation, ECDH, tag computation, hash functions,
 * and deterministic ephemeral key derivation.
 *
 * Verifies:
 * - Stealth key derivation is deterministic
 * - ECDH shared secret consistency (sender and recipient derive the same secret)
 * - stealthTag computation matches across sender and recipient
 * - computeStealthRecipientHash produces consistent results
 * - identifyDeposit correctly identifies deposits for the right recipient
 * - CREATE2 salt computation is deterministic
 * - Deterministic ephemeral key repeatability
 * - Recovery round-trip via scanStealthDeposits
 * - Backward compatibility (random mode)
 * - HD key serialization round-trip
 */

import { describe, it, expect } from "vitest"
import { HDKey } from "@scure/bip32"
import { secp256k1 } from "@noble/curves/secp256k1"
import { bytesToHex } from "@noble/hashes/utils"
import { keccak_256 } from "@noble/hashes/sha3"
import {
  deriveStealthKeys,
  deriveRefundBaseKeys,
  generateStealthDeposit,
  generateDeterministicRefundAddress,
  deriveRefundPrivateKey,
  identifyDeposit,
  recoverSharedSecret,
  computeStealthTag,
  computeStealthRecipientHash,
  extractViewingKeyNode,
  generateDeterministicEphemeralKey,
  scanStealthDeposits,
} from "../src/stealth.js"
import {
  computeStealthTag as hashComputeStealthTag,
  computeStealthRecipientHash as hashComputeStealthRecipientHash,
} from "../src/hash.js"
import { computeSalt } from "../src/create2.js"
import { AztecAddress } from "@aztec/aztec.js/addresses"

const TEST_SECRET_KEY = 0x1234567890abcdef1234567890abcdef1234567890abcdef1234567890abcdefn
const TEST_PORTAL = "0x1234567890abcdef1234567890abcdef12345678" as `0x${string}`
const TEST_RECIPIENT = "0x00000000000000000000000000000000000000000000000000000000deadbeef" as `0x${string}`
const TEST_CHAIN_ID = 31337n

describe("Stealth Key Derivation", () => {
  it("derives deterministic keys from the same secret", () => {
    const keys1 = deriveStealthKeys(TEST_SECRET_KEY)
    const keys2 = deriveStealthKeys(TEST_SECRET_KEY)

    expect(keys1.spendingPrivateKey).toBe(keys2.spendingPrivateKey)
    expect(keys1.spendingPublicKey).toBe(keys2.spendingPublicKey)
    expect(keys1.viewingPrivateKey).toBe(keys2.viewingPrivateKey)
    expect(keys1.viewingPublicKey).toBe(keys2.viewingPublicKey)
  })

  it("derives different keys from different secrets", () => {
    const keys1 = deriveStealthKeys(TEST_SECRET_KEY)
    const keys2 = deriveStealthKeys(TEST_SECRET_KEY + 1n)

    expect(keys1.spendingPrivateKey).not.toBe(keys2.spendingPrivateKey)
    expect(keys1.spendingPublicKey).not.toBe(keys2.spendingPublicKey)
  })

  it("spending and viewing keys are different", () => {
    const keys = deriveStealthKeys(TEST_SECRET_KEY)
    expect(keys.spendingPrivateKey).not.toBe(keys.viewingPrivateKey)
    expect(keys.spendingPublicKey).not.toBe(keys.viewingPublicKey)
  })

  it("public keys are compressed (33 bytes = 66 hex chars + 0x prefix)", () => {
    const keys = deriveStealthKeys(TEST_SECRET_KEY)
    expect(keys.spendingPublicKey).toMatch(/^0x[0-9a-f]{66}$/)
    expect(keys.viewingPublicKey).toMatch(/^0x[0-9a-f]{66}$/)
  })

  it("accepts hex string input", () => {
    const hexKey = `0x${TEST_SECRET_KEY.toString(16).padStart(64, "0")}` as `0x${string}`
    const keysFromBigint = deriveStealthKeys(TEST_SECRET_KEY)
    const keysFromHex = deriveStealthKeys(hexKey)
    expect(keysFromBigint.spendingPrivateKey).toBe(keysFromHex.spendingPrivateKey)
  })
})

describe("ECDH Shared Secret", () => {
  it("sender and recipient derive the same shared secret", () => {
    const recipientKeys = deriveStealthKeys(TEST_SECRET_KEY)

    // Sender generates stealth deposit
    const deposit = generateStealthDeposit(
      recipientKeys.spendingPublicKey,
      TEST_RECIPIENT,
      0n,
      TEST_PORTAL,
      TEST_CHAIN_ID,
    )

    // Recipient recovers the shared secret
    const recoveredSecret = recoverSharedSecret(
      recipientKeys.spendingPrivateKey,
      deposit.ephemeralPublicKey,
    )

    expect(recoveredSecret).toBe(deposit.sharedSecret)
  })

  it("different ephemeral keys produce different shared secrets", () => {
    const recipientKeys = deriveStealthKeys(TEST_SECRET_KEY)

    const deposit1 = generateStealthDeposit(
      recipientKeys.spendingPublicKey,
      TEST_RECIPIENT,
      0n,
      TEST_PORTAL,
      TEST_CHAIN_ID,
    )

    const deposit2 = generateStealthDeposit(
      recipientKeys.spendingPublicKey,
      TEST_RECIPIENT,
      1n,
      TEST_PORTAL,
      TEST_CHAIN_ID,
    )

    // Different ephemeral keys → different shared secrets → different stealth tags
    expect(deposit1.ephemeralPublicKey).not.toBe(deposit2.ephemeralPublicKey)
    expect(deposit1.sharedSecret).not.toBe(deposit2.sharedSecret)
    expect(deposit1.stealthTag).not.toBe(deposit2.stealthTag)
    expect(deposit1.recipientHash).not.toBe(deposit2.recipientHash)
  })
})

describe("Stealth Tag Computation", () => {
  it("stealth.ts and hash.ts produce the same stealthTag", () => {
    const sharedSecret = 0xdeadbeefcafebabedeadbeefcafebabedeadbeefcafebabedeadbeefcafebaben

    const tag1 = computeStealthTag(sharedSecret, TEST_RECIPIENT)
    const tag2 = hashComputeStealthTag(sharedSecret, TEST_RECIPIENT)

    expect(tag1).toBe(tag2)
  })

  it("different shared secrets produce different tags", () => {
    const tag1 = computeStealthTag(0x1111n, TEST_RECIPIENT)
    const tag2 = computeStealthTag(0x2222n, TEST_RECIPIENT)

    expect(tag1).not.toBe(tag2)
  })

  it("different recipients produce different tags", () => {
    const secret = 0xabcdefn
    const tag1 = computeStealthTag(secret, TEST_RECIPIENT)
    const tag2 = computeStealthTag(secret, "0x00000000000000000000000000000000000000000000000000000000aaaabbbb" as `0x${string}`)

    expect(tag1).not.toBe(tag2)
  })
})

describe("Stealth Recipient Hash", () => {
  // Phase A.2 collapsed the recipient_hash signature onto the oxide shape:
  // `(sharedSecret, recipient, portal, l1ChainId)`. Nonce no longer feeds the
  // on-chain commitment; per-deposit uniqueness comes from sharedSecret freshness.
  const SAMPLE_RECIPIENT = AztecAddress.fromString(TEST_RECIPIENT)

  it("stealth.ts and hash.ts produce the same recipientHash", () => {
    const sharedSecret = 0xfeedfacecafebeefn

    const hash1 = computeStealthRecipientHash(sharedSecret, SAMPLE_RECIPIENT, TEST_PORTAL, TEST_CHAIN_ID)
    const hash2 = hashComputeStealthRecipientHash(sharedSecret, SAMPLE_RECIPIENT, TEST_PORTAL, TEST_CHAIN_ID)

    expect(hash1).toBe(hash2)
  })

  it("different shared secrets produce different hashes", () => {
    const hash1 = computeStealthRecipientHash(0x1111n, SAMPLE_RECIPIENT, TEST_PORTAL, TEST_CHAIN_ID)
    const hash2 = computeStealthRecipientHash(0x2222n, SAMPLE_RECIPIENT, TEST_PORTAL, TEST_CHAIN_ID)

    expect(hash1).not.toBe(hash2)
  })

  it("output is a valid Field (starts with 0x00)", () => {
    const hash = computeStealthRecipientHash(0xdeadbeefn, SAMPLE_RECIPIENT, TEST_PORTAL, TEST_CHAIN_ID)

    // sha256ToField truncates the top byte to ensure < 2^254
    expect(hash).toMatch(/^0x00/)
  })
})

describe("Deposit Identification", () => {
  it("identifyDeposit returns true for the correct recipient", () => {
    const recipientKeys = deriveStealthKeys(TEST_SECRET_KEY)

    const deposit = generateStealthDeposit(
      recipientKeys.spendingPublicKey,
      TEST_RECIPIENT,
      0n,
      TEST_PORTAL,
      TEST_CHAIN_ID,
    )

    const isForMe = identifyDeposit(
      recipientKeys.spendingPrivateKey,
      TEST_RECIPIENT,
      deposit.ephemeralPublicKey,
      deposit.stealthTag,
    )

    expect(isForMe).toBe(true)
  })

  it("identifyDeposit returns false for wrong recipient", () => {
    const recipientKeys = deriveStealthKeys(TEST_SECRET_KEY)
    const wrongKeys = deriveStealthKeys(TEST_SECRET_KEY + 1n)

    const deposit = generateStealthDeposit(
      recipientKeys.spendingPublicKey,
      TEST_RECIPIENT,
      0n,
      TEST_PORTAL,
      TEST_CHAIN_ID,
    )

    // Wrong spending key → wrong shared secret → wrong stealth tag
    const isForMe = identifyDeposit(
      wrongKeys.spendingPrivateKey,
      TEST_RECIPIENT,
      deposit.ephemeralPublicKey,
      deposit.stealthTag,
    )

    expect(isForMe).toBe(false)
  })
})

describe("CREATE2 Salt Computation", () => {
  it("computeSalt is deterministic", () => {
    const recipientHash = "0x1234567890abcdef1234567890abcdef1234567890abcdef1234567890abcdef" as `0x${string}`
    const refundAddress = "0x1234567890abcdef1234567890abcdef12345678" as `0x${string}`
    const tokenAddress = "0xaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa" as `0x${string}`

    const salt1 = computeSalt(recipientHash, refundAddress, tokenAddress)
    const salt2 = computeSalt(recipientHash, refundAddress, tokenAddress)

    expect(salt1).toBe(salt2)
  })

  it("different recipientHash produces different salt", () => {
    const refundAddress = "0x1234567890abcdef1234567890abcdef12345678" as `0x${string}`
    const tokenAddress = "0xaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa" as `0x${string}`

    const salt1 = computeSalt("0x1111111111111111111111111111111111111111111111111111111111111111" as `0x${string}`, refundAddress, tokenAddress)
    const salt2 = computeSalt("0x2222222222222222222222222222222222222222222222222222222222222222" as `0x${string}`, refundAddress, tokenAddress)

    expect(salt1).not.toBe(salt2)
  })
})

describe("Full Stealth Flow", () => {
  it("end-to-end: generate deposit, identify, recover secret, compute hashes", () => {
    // Recipient derives stealth keys
    const recipientKeys = deriveStealthKeys(TEST_SECRET_KEY)

    // Sender generates stealth deposit
    const deposit = generateStealthDeposit(
      recipientKeys.spendingPublicKey,
      TEST_RECIPIENT,
      7n,
      TEST_PORTAL,
      TEST_CHAIN_ID,
    )

    // Verify all params are populated
    expect(deposit.ephemeralPrivateKey).toBeGreaterThan(0n)
    expect(deposit.ephemeralPublicKey).toBeTruthy()
    expect(deposit.sharedSecret).toBeGreaterThan(0n)
    expect(deposit.stealthTag).toBeTruthy()
    expect(deposit.recipientHash).toBeTruthy()

    // Recipient identifies the deposit
    const isForMe = identifyDeposit(
      recipientKeys.spendingPrivateKey,
      TEST_RECIPIENT,
      deposit.ephemeralPublicKey,
      deposit.stealthTag,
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
  it("same viewingKeyNode + nonce produces the same ephemeral key", () => {
    const keys = deriveStealthKeys(TEST_SECRET_KEY)
    const node = extractViewingKeyNode(keys.viewingPrivateKey)

    const deposit1 = generateStealthDeposit(
      keys.spendingPublicKey,
      TEST_RECIPIENT,
      0n,
      TEST_PORTAL,
      TEST_CHAIN_ID,
      node,
    )

    const deposit2 = generateStealthDeposit(
      keys.spendingPublicKey,
      TEST_RECIPIENT,
      0n,
      TEST_PORTAL,
      TEST_CHAIN_ID,
      node,
    )

    expect(deposit1.ephemeralPrivateKey).toBe(deposit2.ephemeralPrivateKey)
    expect(deposit1.ephemeralPublicKey).toBe(deposit2.ephemeralPublicKey)
    expect(deposit1.sharedSecret).toBe(deposit2.sharedSecret)
    expect(deposit1.stealthTag).toBe(deposit2.stealthTag)
    expect(deposit1.recipientHash).toBe(deposit2.recipientHash)
  })

  it("different nonces produce different ephemeral keys", () => {
    const keys = deriveStealthKeys(TEST_SECRET_KEY)
    const node = extractViewingKeyNode(keys.viewingPrivateKey)

    const deposit0 = generateStealthDeposit(
      keys.spendingPublicKey,
      TEST_RECIPIENT,
      0n,
      TEST_PORTAL,
      TEST_CHAIN_ID,
      node,
    )

    const deposit1 = generateStealthDeposit(
      keys.spendingPublicKey,
      TEST_RECIPIENT,
      1n,
      TEST_PORTAL,
      TEST_CHAIN_ID,
      node,
    )

    expect(deposit0.ephemeralPrivateKey).not.toBe(deposit1.ephemeralPrivateKey)
    expect(deposit0.ephemeralPublicKey).not.toBe(deposit1.ephemeralPublicKey)
    expect(deposit0.stealthTag).not.toBe(deposit1.stealthTag)
  })

  it("backward compatibility: generateStealthDeposit without viewingKeyNode still works (random)", () => {
    const keys = deriveStealthKeys(TEST_SECRET_KEY)

    const deposit1 = generateStealthDeposit(
      keys.spendingPublicKey,
      TEST_RECIPIENT,
      0n,
      TEST_PORTAL,
      TEST_CHAIN_ID,
    )

    const deposit2 = generateStealthDeposit(
      keys.spendingPublicKey,
      TEST_RECIPIENT,
      0n,
      TEST_PORTAL,
      TEST_CHAIN_ID,
    )

    // Random mode: same inputs produce different ephemeral keys
    expect(deposit1.ephemeralPrivateKey).not.toBe(deposit2.ephemeralPrivateKey)
    expect(deposit1.ephemeralPublicKey).not.toBe(deposit2.ephemeralPublicKey)
  })

  it("serialization round-trip: xpriv → HDKey.fromExtendedKey → same ephemeral keys", () => {
    const keys = deriveStealthKeys(TEST_SECRET_KEY)
    const node = extractViewingKeyNode(keys.viewingPrivateKey)

    // Serialize to xpriv string
    const xpriv = node.privateExtendedKey

    // Deserialize
    const restored = HDKey.fromExtendedKey(xpriv)

    // Both nodes should produce the same ephemeral key
    const key1 = generateDeterministicEphemeralKey(node, 42n, TEST_CHAIN_ID)
    const key2 = generateDeterministicEphemeralKey(restored, 42n, TEST_CHAIN_ID)

    expect(key1).toBe(key2)
  })

  it("deterministic deposit is identifiable by recipient", () => {
    const keys = deriveStealthKeys(TEST_SECRET_KEY)
    const node = extractViewingKeyNode(keys.viewingPrivateKey)

    const deposit = generateStealthDeposit(
      keys.spendingPublicKey,
      TEST_RECIPIENT,
      5n,
      TEST_PORTAL,
      TEST_CHAIN_ID,
      node,
    )

    const isForMe = identifyDeposit(
      keys.spendingPrivateKey,
      TEST_RECIPIENT,
      deposit.ephemeralPublicKey,
      deposit.stealthTag,
    )

    expect(isForMe).toBe(true)
  })
})

describe("Stealth Deposit Recovery (scanStealthDeposits)", () => {
  it("scanStealthDeposits re-derives the same addresses as individual generateStealthDeposit calls", () => {
    const keys = deriveStealthKeys(TEST_SECRET_KEY)
    const node = extractViewingKeyNode(keys.viewingPrivateKey)

    // Generate deposits individually
    const individualDeposits = []
    for (let nonce = 0n; nonce < 5n; nonce++) {
      individualDeposits.push(
        generateStealthDeposit(
          keys.spendingPublicKey,
          TEST_RECIPIENT,
          nonce,
          TEST_PORTAL,
          TEST_CHAIN_ID,
          node,
        ),
      )
    }

    // Scan deposits via recovery function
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
      expect(scanned[i].sharedSecret).toBe(individualDeposits[i].sharedSecret)
      expect(scanned[i].stealthTag).toBe(individualDeposits[i].stealthTag)
      expect(scanned[i].recipientHash).toBe(individualDeposits[i].recipientHash)
    }
  })

  it("scanStealthDeposits works with non-zero start nonce", () => {
    const keys = deriveStealthKeys(TEST_SECRET_KEY)
    const node = extractViewingKeyNode(keys.viewingPrivateKey)

    const deposit5 = generateStealthDeposit(
      keys.spendingPublicKey,
      TEST_RECIPIENT,
      5n,
      TEST_PORTAL,
      TEST_CHAIN_ID,
      node,
    )

    const scanned = scanStealthDeposits(
      TEST_SECRET_KEY,
      TEST_RECIPIENT,
      TEST_PORTAL,
      TEST_CHAIN_ID,
      5n,
      6n,
    )

    expect(scanned).toHaveLength(1)
    expect(scanned[0].nonce).toBe(5n)
    expect(scanned[0].recipientHash).toBe(deposit5.recipientHash)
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

describe("Refund Base Keys (Scalar Indexing)", () => {
  it("derives deterministic keys from the same secret", () => {
    const keys1 = deriveRefundBaseKeys(TEST_SECRET_KEY)
    const keys2 = deriveRefundBaseKeys(TEST_SECRET_KEY)

    expect(keys1.refundBasePrivateKey).toBe(keys2.refundBasePrivateKey)
    expect(keys1.refundBasePublicKey).toBe(keys2.refundBasePublicKey)
  })

  it("derives different keys from different secrets", () => {
    const keys1 = deriveRefundBaseKeys(TEST_SECRET_KEY)
    const keys2 = deriveRefundBaseKeys(TEST_SECRET_KEY + 1n)

    expect(keys1.refundBasePrivateKey).not.toBe(keys2.refundBasePrivateKey)
    expect(keys1.refundBasePublicKey).not.toBe(keys2.refundBasePublicKey)
  })

  it("refund base key is different from spending and viewing keys", () => {
    const stealthKeys = deriveStealthKeys(TEST_SECRET_KEY)
    const refundKeys = deriveRefundBaseKeys(TEST_SECRET_KEY)

    expect(refundKeys.refundBasePrivateKey).not.toBe(stealthKeys.spendingPrivateKey)
    expect(refundKeys.refundBasePrivateKey).not.toBe(stealthKeys.viewingPrivateKey)
  })

  it("public key is compressed (33 bytes)", () => {
    const keys = deriveRefundBaseKeys(TEST_SECRET_KEY)
    expect(keys.refundBasePublicKey).toMatch(/^0x[0-9a-f]{66}$/)
  })

  it("accepts hex string input", () => {
    const hexKey = `0x${TEST_SECRET_KEY.toString(16).padStart(64, "0")}` as `0x${string}`
    const keysFromBigint = deriveRefundBaseKeys(TEST_SECRET_KEY)
    const keysFromHex = deriveRefundBaseKeys(hexKey)
    expect(keysFromBigint.refundBasePrivateKey).toBe(keysFromHex.refundBasePrivateKey)
  })
})

describe("Scalar-Indexed Refund Addresses", () => {
  it("same base pubkey + nonce produces the same address", () => {
    const keys = deriveRefundBaseKeys(TEST_SECRET_KEY)
    const addr1 = generateDeterministicRefundAddress(keys.refundBasePublicKey, 0n)
    const addr2 = generateDeterministicRefundAddress(keys.refundBasePublicKey, 0n)

    expect(addr1).toBe(addr2)
  })

  it("different nonces produce different addresses", () => {
    const keys = deriveRefundBaseKeys(TEST_SECRET_KEY)
    const addr0 = generateDeterministicRefundAddress(keys.refundBasePublicKey, 0n)
    const addr1 = generateDeterministicRefundAddress(keys.refundBasePublicKey, 1n)
    const addr2 = generateDeterministicRefundAddress(keys.refundBasePublicKey, 2n)

    expect(addr0).not.toBe(addr1)
    expect(addr1).not.toBe(addr2)
    expect(addr0).not.toBe(addr2)
  })

  it("address is a valid Ethereum address (20 bytes)", () => {
    const keys = deriveRefundBaseKeys(TEST_SECRET_KEY)
    const addr = generateDeterministicRefundAddress(keys.refundBasePublicKey, 0n)

    expect(addr).toMatch(/^0x[0-9a-fA-F]{40}$/)
  })

  it("deriveRefundPrivateKey produces a key that matches the public address", () => {
    const keys = deriveRefundBaseKeys(TEST_SECRET_KEY)

    for (const nonce of [0n, 1n, 5n, 100n]) {
      const expectedAddress = generateDeterministicRefundAddress(keys.refundBasePublicKey, nonce)
      const privKey = deriveRefundPrivateKey(keys.refundBasePrivateKey, nonce)

      // Derive address from private key
      const pubKey = secp256k1.getPublicKey(privKey, false)
      const pubKeyWithoutPrefix = pubKey.slice(1)
      const hash = keccak_256(pubKeyWithoutPrefix)
      const derivedAddress = `0x${bytesToHex(hash.slice(12))}`

      expect(derivedAddress.toLowerCase()).toBe(expectedAddress.toLowerCase())
    }
  })

  it("different base keys produce different addresses for the same nonce", () => {
    const keys1 = deriveRefundBaseKeys(TEST_SECRET_KEY)
    const keys2 = deriveRefundBaseKeys(TEST_SECRET_KEY + 1n)

    const addr1 = generateDeterministicRefundAddress(keys1.refundBasePublicKey, 0n)
    const addr2 = generateDeterministicRefundAddress(keys2.refundBasePublicKey, 0n)

    expect(addr1).not.toBe(addr2)
  })
})
