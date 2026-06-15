import { describe, it, expect } from "vitest"
import { Fr } from "@aztec/aztec.js/fields"
import { AztecAddress } from "@aztec/aztec.js/addresses"
import { toFunctionSelector, toEventSelector, type AbiFunction, type AbiEvent } from "viem"

import {
  deriveMnemonicFromSecretKey,
  deriveL1PrivateKey,
  deriveL1Address,
  computeStealthRecipientHash,
  computeClaimContentHash,
  computeSalt,
  CONSTANT_SECRET_HASH,
  TEEPortalAbi,
} from "../src/index.js"

// Local helper preserving the legacy `(portal, recipient, derivationIndex,
// chainId)` shape used by these tests. The `derivationIndex` field is folded
// back into the oxide-aligned `sharedSecret` slot — see the comment in
// `integration.test.ts` for why this is sufficient for distinct-output tests.
const computeRecipientHash = (
  portal: `0x${string}`,
  recipient: `0x${string}`,
  derivationIndex: bigint,
  chainId: bigint,
) =>
  computeStealthRecipientHash(
    derivationIndex,
    AztecAddress.fromString(recipient),
    portal,
    chainId,
  ) as `0x${string}`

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
      const recipient = ("0x" + "2a".repeat(32)) as `0x${string}`
      const derivationIndex = 0n
      const chainId = 1n

      const hash1 = computeRecipientHash(portal, recipient, derivationIndex, chainId)
      const hash2 = computeRecipientHash(portal, recipient, derivationIndex, chainId)

      expect(hash1).toBe(hash2)
      expect(hash1).toMatch(/^0x[a-fA-F0-9]{64}$/)
    })

    it("should produce different hashes for different inputs", () => {
      const portal = "0x1234567890123456789012345678901234567890" as const
      const recipient = ("0x" + "2a".repeat(32)) as `0x${string}`
      const chainId = 1n

      const hash0 = computeRecipientHash(portal, recipient, 0n, chainId)
      const hash1 = computeRecipientHash(portal, recipient, 1n, chainId)

      expect(hash0).not.toBe(hash1)
    })

    it("should produce field-compatible hash (top byte is 0)", () => {
      const portal = "0x1234567890123456789012345678901234567890" as const
      const recipient = ("0x" + "2a".repeat(32)) as `0x${string}`
      const derivationIndex = 0n
      const chainId = 1n

      const hash = computeRecipientHash(portal, recipient, derivationIndex, chainId)

      // First byte should be 0 for Field compatibility
      expect(hash.slice(2, 4)).toBe("00")
    })
  })

  describe("Content Hash", () => {
    it("should compute consistent claim content hash", () => {
      const recipientHash = ("0x" + "2a".repeat(32)) as `0x${string}`
      const amount = 1000000n // 1e6

      const hash1 = computeClaimContentHash(recipientHash, amount)
      const hash2 = computeClaimContentHash(recipientHash, amount)

      expect(hash1).toBe(hash2)
      expect(hash1).toMatch(/^0x[a-fA-F0-9]{64}$/)
    })

    it("should produce different hashes for different amounts", () => {
      const recipientHash = ("0x" + "2a".repeat(32)) as `0x${string}`

      const hash1 = computeClaimContentHash(recipientHash, 1000n)
      const hash2 = computeClaimContentHash(recipientHash, 2000n)

      expect(hash1).not.toBe(hash2)
    })

    it("should produce field-compatible hash (top byte is 0)", () => {
      const recipientHash = ("0x" + "2a".repeat(32)) as `0x${string}`
      const amount = 1000000000000000000n

      const hash = computeClaimContentHash(recipientHash, amount)

      // First byte should be 0 for Field compatibility
      expect(hash.slice(2, 4)).toBe("00")
    })
  })

  describe("CREATE2 Salt", () => {
    it("should compute deterministic salt", () => {
      const recipientHash = ("0x" + "2a".repeat(32)) as `0x${string}`
      const refundAddress = "0x1234567890123456789012345678901234567890" as `0x${string}`
      const tokenAddress = "0xabcdefabcdefabcdefabcdefabcdefabcdefabcd" as `0x${string}`

      const salt1 = computeSalt(recipientHash, refundAddress, tokenAddress)
      const salt2 = computeSalt(recipientHash, refundAddress, tokenAddress)

      expect(salt1).toBe(salt2)
      expect(salt1).toMatch(/^0x[a-fA-F0-9]{64}$/)
    })

    it("should produce different salts for different recipient hashes", () => {
      const refundAddress = "0x1234567890123456789012345678901234567890" as `0x${string}`
      const tokenAddress = "0xabcdefabcdefabcdefabcdefabcdefabcdefabcd" as `0x${string}`

      const salt1 = computeSalt(("0x" + "aa".repeat(32)) as `0x${string}`, refundAddress, tokenAddress)
      const salt2 = computeSalt(("0x" + "bb".repeat(32)) as `0x${string}`, refundAddress, tokenAddress)

      expect(salt1).not.toBe(salt2)
    })

    it("should produce different salts for different refund addresses", () => {
      const recipientHash = ("0x" + "2a".repeat(32)) as `0x${string}`
      const tokenAddress = "0xabcdefabcdefabcdefabcdefabcdefabcdefabcd" as `0x${string}`

      const salt1 = computeSalt(recipientHash, "0x1111111111111111111111111111111111111111", tokenAddress)
      const salt2 = computeSalt(recipientHash, "0x2222222222222222222222222222222222222222", tokenAddress)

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

  // ── Portal ABI parity with oxide ──────────────────────────────────────────
  //
  // Source-of-truth selectors and topic0s — computed via `cast sig` /
  // `cast sig-event` against oxide's `TEEPortal.sol`:
  //
  //   deposit(bytes32,uint256,bytes)             -> 0x1acc8486
  //   Deposit(bytes32,uint256,bytes32,uint256)   -> topic0 0x8154af7b...
  //   WithdrawFromAztec(address,uint256)         -> topic0 0xa0685fcd...
  //
  // Trailing-bytes seam for the TEE attestation argument:
  //
  //   withdraw(address,uint256,uint256,uint256,bytes32[],bytes) -> 0x016cb283
  //
  // These tests pin the shape so a regression in deposit/Deposit naming,
  // `bool withCaller` reappearing, or the trailing `bytes _teeSignature`
  // dropping re-breaks them.

  const findFn = (name: string): AbiFunction => {
    const entry = TEEPortalAbi.find((item) => item.type === "function" && item.name === name)
    if (!entry) throw new Error(`Function ${name} missing from TEEPortalAbi`)
    return entry as AbiFunction
  }

  const findEvent = (name: string): AbiEvent => {
    const entry = TEEPortalAbi.find((item) => item.type === "event" && item.name === name)
    if (!entry) throw new Error(`Event ${name} missing from TEEPortalAbi`)
    return entry as AbiEvent
  }

  describe("Portal ABI parity with oxide", () => {
    it("TEEPortalAbi exposes deposit(bytes32,uint256) matching oxide", () => {
      const deposit = findFn("deposit")
      expect(toFunctionSelector(deposit)).toBe("0x1de26e16")
    })

    it("TEEPortalAbi exposes Deposit event with oxide topic0", () => {
      const event = findEvent("Deposit")
      expect(toEventSelector(event)).toBe(
        "0x8154af7b1b360f500640de68c82af19c52c4ad4189d7a7c7a41506e19a1fdd6c",
      )
    })

    it("TEEPortalAbi does NOT expose legacy depositToAztec entrypoint", () => {
      const legacy = TEEPortalAbi.find(
        (item) => item.type === "function" && item.name === "depositToAztec",
      )
      expect(legacy).toBeUndefined()
    })

    it("TEEPortalAbi does NOT expose legacy DepositToAztec event", () => {
      const legacy = TEEPortalAbi.find(
        (item) => item.type === "event" && item.name === "DepositToAztec",
      )
      expect(legacy).toBeUndefined()
    })

    it("TEEPortalAbi exposes WithdrawFromAztec event with oxide topic0", () => {
      const event = findEvent("WithdrawFromAztec")
      expect(toEventSelector(event)).toBe(
        "0xa0685fcd734c51b121db96373b45a08eb1334de2ca5464b4c78210885dbfc430",
      )
    })

    it("TEEPortalAbi exposes withdraw with the WithdrawArgs struct shape", () => {
      const withdraw = findFn("withdraw")

      // Single struct arg (ITEEPortal.WithdrawArgs) — no flat positional args.
      expect(withdraw.inputs.length).toBe(1)
      const args = withdraw.inputs[0] as {
        type: string
        components: { name: string; type: string; components?: { name: string }[] }[]
      }
      expect(args.type).toBe("tuple")

      // Trailing field is `bytes teeSignature` (the TEE attestation seam);
      // `bytes32 withdrawalId` sits immediately before it.
      const last = args.components[args.components.length - 1]
      expect(last.type).toBe("bytes")
      expect(last.name).toBe("teeSignature")
      const idParam = args.components[args.components.length - 2]
      expect(idParam.type).toBe("bytes32")
      expect(idParam.name).toBe("withdrawalId")

      // The nested content tuple carries the tipped fields.
      const content = args.components.find((c) => c.name === "content")!
      const contentNames = (content.components ?? []).map((c) => c.name)
      expect(contentNames).toContain("processorTip")
      expect(contentNames).toContain("proverTip")
      expect(contentNames).toContain("randomness")
    })
  })
})
