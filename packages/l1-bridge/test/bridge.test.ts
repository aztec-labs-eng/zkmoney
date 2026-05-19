import { describe, it, expect } from "vitest"
import { Fr } from "@aztec/aztec.js/fields"

import {
  deriveMnemonicFromSecretKey,
  deriveL1PrivateKey,
  deriveL1Address,
  computeRecipientHash,
  computeClaimContentHash,
  computeSalt,
  CONSTANT_SECRET_HASH,
} from "../src/index.js"

describe("L1 Bridge", () => {
  const TEST_SECRET_KEY = Fr.random()

  describe("Key Derivation", () => {
    it("should derive deterministic mnemonic from secret key", () => {
      const mnemonic1 = deriveMnemonicFromSecretKey(TEST_SECRET_KEY)
      const mnemonic2 = deriveMnemonicFromSecretKey(TEST_SECRET_KEY)

      expect(mnemonic1).toBe(mnemonic2)
      expect(mnemonic1.split(" ").length).toBe(24)
    })

    it("should derive different keys for different indices", () => {
      const mnemonic = deriveMnemonicFromSecretKey(TEST_SECRET_KEY)

      const key0 = deriveL1PrivateKey(mnemonic, 0)
      const key1 = deriveL1PrivateKey(mnemonic, 1)
      const key2 = deriveL1PrivateKey(mnemonic, 2)

      expect(key0).not.toBe(key1)
      expect(key1).not.toBe(key2)
      expect(key0).not.toBe(key2)
    })

    it("should derive addresses from private keys", () => {
      const mnemonic = deriveMnemonicFromSecretKey(TEST_SECRET_KEY)

      const address0 = deriveL1Address(mnemonic, 0)
      const address1 = deriveL1Address(mnemonic, 1)

      expect(address0).toMatch(/^0x[a-fA-F0-9]{40}$/)
      expect(address1).toMatch(/^0x[a-fA-F0-9]{40}$/)
      expect(address0).not.toBe(address1)
    })
  })

  describe("Recipient Hash", () => {
    it("should compute consistent recipient hash", () => {
      const portal = "0x1234567890123456789012345678901234567890" as const
      const recipient = ("0x" + "ab".repeat(32)) as `0x${string}`
      const derivationIndex = 0n
      const chainId = 1n

      const hash1 = computeRecipientHash(portal, recipient, 0n, derivationIndex, chainId)
      const hash2 = computeRecipientHash(portal, recipient, 0n, derivationIndex, chainId)

      expect(hash1).toBe(hash2)
      expect(hash1).toMatch(/^0x[a-fA-F0-9]{64}$/)
    })

    it("should produce different hashes for different inputs", () => {
      const portal = "0x1234567890123456789012345678901234567890" as const
      const recipient = ("0x" + "ab".repeat(32)) as `0x${string}`
      const chainId = 1n

      const hash0 = computeRecipientHash(portal, recipient, 0n, 0n, chainId)
      const hash1 = computeRecipientHash(portal, recipient, 0n, 1n, chainId)

      expect(hash0).not.toBe(hash1)
    })

    it("should produce field-compatible hash (top byte is 0)", () => {
      const portal = "0x1234567890123456789012345678901234567890" as const
      const recipient = ("0x" + "ab".repeat(32)) as `0x${string}`
      const derivationIndex = 0n
      const chainId = 1n

      const hash = computeRecipientHash(portal, recipient, 0n, derivationIndex, chainId)

      // First byte should be 0 for Field compatibility
      expect(hash.slice(2, 4)).toBe("00")
    })
  })

  describe("Content Hash", () => {
    it("should compute consistent claim content hash", () => {
      const recipientHash = ("0x" + "ab".repeat(32)) as `0x${string}`
      const amount = 1000000n // 1e6

      const hash1 = computeClaimContentHash(recipientHash, amount, 0n)
      const hash2 = computeClaimContentHash(recipientHash, amount, 0n)

      expect(hash1).toBe(hash2)
      expect(hash1).toMatch(/^0x[a-fA-F0-9]{64}$/)
    })

    it("should produce different hashes for different amounts", () => {
      const recipientHash = ("0x" + "ab".repeat(32)) as `0x${string}`

      const hash1 = computeClaimContentHash(recipientHash, 1000n, 0n)
      const hash2 = computeClaimContentHash(recipientHash, 2000n, 0n)

      expect(hash1).not.toBe(hash2)
    })

    it("should produce field-compatible hash (top byte is 0)", () => {
      const recipientHash = ("0x" + "ab".repeat(32)) as `0x${string}`
      const amount = 1000000000000000000n

      const hash = computeClaimContentHash(recipientHash, amount, 0n)

      // First byte should be 0 for Field compatibility
      expect(hash.slice(2, 4)).toBe("00")
    })
  })

  describe("CREATE2 Salt", () => {
    it("should compute deterministic salt", () => {
      const recipientHash = ("0x" + "ab".repeat(32)) as `0x${string}`
      const recoveryAddress = "0x1234567890123456789012345678901234567890" as `0x${string}`
      const tokenAddress = "0xabcdefabcdefabcdefabcdefabcdefabcdefabcd" as `0x${string}`

      const salt1 = computeSalt(recipientHash, recoveryAddress, tokenAddress, 0n)
      const salt2 = computeSalt(recipientHash, recoveryAddress, tokenAddress, 0n)

      expect(salt1).toBe(salt2)
      expect(salt1).toMatch(/^0x[a-fA-F0-9]{64}$/)
    })

    it("should produce different salts for different recipient hashes", () => {
      const recoveryAddress = "0x1234567890123456789012345678901234567890" as `0x${string}`
      const tokenAddress = "0xabcdefabcdefabcdefabcdefabcdefabcdefabcd" as `0x${string}`

      const salt1 = computeSalt(("0x" + "aa".repeat(32)) as `0x${string}`, recoveryAddress, tokenAddress, 0n)
      const salt2 = computeSalt(("0x" + "bb".repeat(32)) as `0x${string}`, recoveryAddress, tokenAddress, 0n)

      expect(salt1).not.toBe(salt2)
    })

    it("should produce different salts for different refund addresses", () => {
      const recipientHash = ("0x" + "ab".repeat(32)) as `0x${string}`
      const tokenAddress = "0xabcdefabcdefabcdefabcdefabcdefabcdefabcd" as `0x${string}`

      const salt1 = computeSalt(recipientHash, "0x1111111111111111111111111111111111111111", tokenAddress, 0n)
      const salt2 = computeSalt(recipientHash, "0x2222222222222222222222222222222222222222", tokenAddress, 0n)

      expect(salt1).not.toBe(salt2)
    })
  })

  describe("Constants", () => {
    it("should have correct constant secret hash", () => {
      expect(CONSTANT_SECRET_HASH).toMatch(/^0x[a-fA-F0-9]{64}$/)
      expect(CONSTANT_SECRET_HASH).toBe(
        "0x1f8eff65d91ed781c2e7a28a2ff99b7f7506b7293121b5ffcf3cd339c84d2250",
      )
    })
  })
})
