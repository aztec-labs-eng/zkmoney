import { describe, it, expect, beforeAll } from "vitest"
import {
  createPublicClient,
  createWalletClient,
  http,
  parseEther,
  type Chain,
  type PublicClient,
  type WalletClient,
} from "viem"
import { privateKeyToAccount } from "viem/accounts"
import { foundry } from "viem/chains"
import { Fr } from "@aztec/aztec.js/fields"

import {
  BridgeManager,
  deriveMnemonicFromSecretKey,
  deriveL1PrivateKey,
  deriveL1Address,
  computeRecipientHash,
  computeClaimContentHash,
  CONSTANT_SECRET_HASH,
} from "../src/index.js"

describe("L1 Bridge", () => {
  // Test accounts
  const RELAYER_PRIVATE_KEY =
    "0xac0974bec39a17e36ba4a6b4d238ff944bacb478cbed5efcae784d7bf4f2ff80" as const // Anvil account 0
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

      const hash1 = computeRecipientHash(portal, recipient, derivationIndex, chainId)
      const hash2 = computeRecipientHash(portal, recipient, derivationIndex, chainId)

      expect(hash1).toBe(hash2)
      expect(hash1).toMatch(/^0x[a-fA-F0-9]{64}$/)
    })

    it("should produce different hashes for different inputs", () => {
      const portal = "0x1234567890123456789012345678901234567890" as const
      const recipient = ("0x" + "ab".repeat(32)) as `0x${string}`
      const chainId = 1n

      const hash0 = computeRecipientHash(portal, recipient, 0n, chainId)
      const hash1 = computeRecipientHash(portal, recipient, 1n, chainId)

      expect(hash0).not.toBe(hash1)
    })

    it("should produce field-compatible hash (top byte is 0)", () => {
      const portal = "0x1234567890123456789012345678901234567890" as const
      const recipient = ("0x" + "ab".repeat(32)) as `0x${string}`
      const derivationIndex = 0n
      const chainId = 1n

      const hash = computeRecipientHash(portal, recipient, derivationIndex, chainId)

      // First byte should be 0 for Field compatibility
      expect(hash.slice(2, 4)).toBe("00")
    })
  })

  describe("Content Hash", () => {
    it("should compute consistent claim content hash", () => {
      const recipientHash = ("0x" + "ab".repeat(32)) as `0x${string}`
      const amount = 1000000000000000000n // 1e18

      const hash1 = computeClaimContentHash(recipientHash, amount)
      const hash2 = computeClaimContentHash(recipientHash, amount)

      expect(hash1).toBe(hash2)
      expect(hash1).toMatch(/^0x[a-fA-F0-9]{64}$/)
    })

    it("should produce different hashes for different amounts", () => {
      const recipientHash = ("0x" + "ab".repeat(32)) as `0x${string}`

      const hash1 = computeClaimContentHash(recipientHash, 1000n)
      const hash2 = computeClaimContentHash(recipientHash, 2000n)

      expect(hash1).not.toBe(hash2)
    })

    it("should produce field-compatible hash (top byte is 0)", () => {
      const recipientHash = ("0x" + "ab".repeat(32)) as `0x${string}`
      const amount = 1000000000000000000n

      const hash = computeClaimContentHash(recipientHash, amount)

      // First byte should be 0 for Field compatibility
      expect(hash.slice(2, 4)).toBe("00")
    })
  })

  describe("Constants", () => {
    it("should have correct constant secret hash", () => {
      // CONSTANT_SECRET_HASH is poseidon2Hash([Fr.ZERO], DomainSeparator.SECRET_HASH)
      // Poseidon2 output is not sha256-truncated so top byte is not guaranteed to be 0x00
      expect(CONSTANT_SECRET_HASH).toMatch(/^0x[a-fA-F0-9]{64}$/)
      expect(CONSTANT_SECRET_HASH).toBe("0x1f8eff65d91ed781c2e7a28a2ff99b7f7506b7293121b5ffcf3cd339c84d2250")
    })
  })

  // Integration tests (require Anvil + deployed contracts)
  describe.skip("Integration", () => {
    let publicClient: PublicClient
    let relayerClient: WalletClient
    let bridgeManager: BridgeManager

    beforeAll(async () => {
      publicClient = createPublicClient({
        chain: foundry,
        transport: http("http://localhost:8545"),
      })

      const relayerAccount = privateKeyToAccount(RELAYER_PRIVATE_KEY)
      relayerClient = createWalletClient({
        account: relayerAccount,
        chain: foundry,
        transport: http("http://localhost:8545"),
      })

      // These would be the deployed contract addresses
      bridgeManager = new BridgeManager({
        l1RpcUrl: "http://localhost:8545",
        chainId: 31337n,
        policyAddress: "0x..." as `0x${string}`, // Deploy first
        portalAddress: "0x..." as `0x${string}`, // Deploy first
        tokenAddress: "0x..." as `0x${string}`, // Deploy first
        l2BridgeAddress: "0x..." as `0x${string}`, // Deploy first
      })

      bridgeManager.setRelayer(RELAYER_PRIVATE_KEY, foundry)
    })

    it("should setup deposit EOA", async () => {
      // This test requires:
      // 1. Anvil running with Prague EVM (for EIP-7702)
      // 2. Deployed BridgePolicy contract
      // 3. Deployed ObsidionTokenPortal contract
      // 4. Deployed ERC20 token contract

      // Create test L2 address (would come from ObsidionAccount)
      const aztecRecipient = { toString: () => "0x" + "12".repeat(32) } as any

      // Create setup signatures
      const signatures = await bridgeManager.createSetupSignatures(
        TEST_SECRET_KEY,
        aztecRecipient,
        0, // derivationIndex
      )

      expect(signatures.eoaAddress).toMatch(/^0x[a-fA-F0-9]{40}$/)
      expect(signatures.recipientHash).toMatch(/^0x[a-fA-F0-9]{64}$/)

      // Submit setup (requires EIP-7702 support)
      // Note: submitSetup now only takes signatures object (recipientHash computed off-chain)
      // const result = await bridgeManager.submitSetup(signatures);
      // expect(result.txHash).toMatch(/^0x[a-fA-F0-9]{64}$/);
    })

    it("should sweep tokens to Aztec", async () => {
      // Requires setup EOA first, then:
      // 1. Fund deposit EOA with ERC20 tokens
      // 2. Call sweepToAztec
      // 3. Verify portal event emitted
      // const eoaAddress = "0x...";
      // const result = await bridgeManager.submitSweep(eoaAddress);
      // expect(result.amount).toBeGreaterThan(0n);
      // expect(result.messageLeafIndex).toBeGreaterThanOrEqual(0n);
    })
  })
})
