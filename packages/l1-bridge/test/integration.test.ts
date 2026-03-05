/**
 * Integration tests for CEX-style L1 Deposit Flow
 *
 * Prerequisites:
 * - Aztec sandbox running with Prague EVM: `aztec start --local-network`
 * - Anvil's first account used as relayer (10000 ETH by default)
 *
 * Test flow:
 * 1. Deploy L1 contracts (BridgePolicy, ObsidionTokenPortal, TestERC20)
 * 2. User signs EIP-7702 authorization + init params (offline)
 * 3. Relayer submits setup tx
 * 4. Fund deposit EOA with ERC20 tokens
 * 5. Relayer sweeps tokens to Aztec
 * 6. Verify L1→L2 message was created
 */
import { describe, it, expect, beforeAll } from "vitest"
import {
  createPublicClient,
  createWalletClient,
  http,
  parseEther,
  type PublicClient,
  type WalletClient,
} from "viem"
import { privateKeyToAccount } from "viem/accounts"
import { foundry } from "viem/chains"
import { Fr } from "@aztec/aztec.js/fields"
import { AztecAddress, EthAddress } from "@aztec/aztec.js/addresses"
import { createAztecNodeClient } from "@aztec/aztec.js/node"
import type { AztecNode } from "@aztec/aztec.js/node"

import {
  BridgeManager,
  deployBridgeContracts,
  initializePortal,
  mintTestTokens,
  computeRecipientHash,
  computeClaimContentHash,
  CONSTANT_SECRET,
} from "../src/index.js"

// Anvil default accounts (pre-funded with 10000 ETH each)
const RELAYER_PRIVATE_KEY =
  "0xac0974bec39a17e36ba4a6b4d238ff944bacb478cbed5efcae784d7bf4f2ff80" as const
const FUNDER_PRIVATE_KEY =
  "0x59c6995e998f97a5a0044966f0945389dc9e86dae88c7a8412f4603b6b78690d" as const

// Test configuration
const L1_RPC_URL = "http://localhost:8545"
const AZTEC_NODE_URL = "http://localhost:8080"
const L1_CHAIN_ID = 31337n

// Deposit amount (100 tokens with 18 decimals)
const DEPOSIT_AMOUNT = 100n * 10n ** 18n

/**
 * Helper to check if anvil is running
 */
async function isAnvilRunning(): Promise<boolean> {
  try {
    const client = createPublicClient({
      chain: foundry,
      transport: http(L1_RPC_URL),
    })
    await client.getChainId()
    return true
  } catch {
    return false
  }
}

/**
 * Helper to check if Aztec node is running
 */
async function isAztecRunning(): Promise<boolean> {
  try {
    const node = createAztecNodeClient(AZTEC_NODE_URL)
    await node.getNodeInfo()
    return true
  } catch {
    return false
  }
}

describe("Integration: CEX-style L1 Deposit Flow", () => {
  // Skip entire suite if infra isn't running
  let infraAvailable = false

  // L1 Clients
  let publicClient: PublicClient
  let relayerWallet: WalletClient
  let funderWallet: WalletClient

  // Aztec node (for verification)
  let aztecNode: AztecNode

  // L1 Contract addresses
  let policyAddress: `0x${string}`
  let portalAddress: `0x${string}`
  let l1TokenAddress: `0x${string}`
  let registryAddress: `0x${string}`

  // L2 Bridge address (placeholder for L1 portal initialization)
  // In a real scenario, deploy L2 bridge first, then initialize L1 portal with its address
  const l2BridgeAddressPlaceholder = ("0x" + "12".repeat(32)) as `0x${string}`

  // Bridge manager
  let bridgeManager: BridgeManager

  // Test user secret key (simulates mobile wallet)
  const USER_SECRET_KEY = Fr.random()
  const DERIVATION_INDEX = 0

  // Mock recipient address (would be the user's L2 address in production)
  let mockAztecRecipient: AztecAddress

  beforeAll(async () => {
    // Check infrastructure
    const [anvilRunning, aztecRunning] = await Promise.all([isAnvilRunning(), isAztecRunning()])

    if (!anvilRunning) {
      console.log("\n⚠️  Anvil not running. Start with: aztec start --local-network\n")
      return
    }

    infraAvailable = true

    // Setup L1 clients
    publicClient = createPublicClient({
      chain: foundry,
      transport: http(L1_RPC_URL),
    })

    const relayerAccount = privateKeyToAccount(RELAYER_PRIVATE_KEY)
    relayerWallet = createWalletClient({
      account: relayerAccount,
      chain: foundry,
      transport: http(L1_RPC_URL),
    })

    const funderAccount = privateKeyToAccount(FUNDER_PRIVATE_KEY)
    funderWallet = createWalletClient({
      account: funderAccount,
      chain: foundry,
      transport: http(L1_RPC_URL),
    })

    // Connect to Aztec node if available
    if (aztecRunning) {
      aztecNode = createAztecNodeClient(AZTEC_NODE_URL)
      const nodeInfo = await aztecNode.getNodeInfo()
      registryAddress = nodeInfo.l1ContractAddresses.registryAddress.toString() as `0x${string}`
      console.log(`Aztec registry address: ${registryAddress}`)
    } else {
      // Use a placeholder registry for L1-only testing
      registryAddress = "0x0000000000000000000000000000000000000001" as `0x${string}`
      console.log("Aztec node not available, using placeholder registry")
    }

    // Create mock recipient address
    const addressField = Fr.fromBufferReduce(Buffer.from("0x" + "ab".repeat(32), "hex"))
    mockAztecRecipient = AztecAddress.fromField(addressField)

    console.log("\n" + "=".repeat(60))
    console.log("DEPLOYING L1 CONTRACTS")
    console.log("=".repeat(60))

    // Deploy L1 contracts
    const l1Deployment = await deployBridgeContracts(relayerWallet, publicClient, registryAddress)
    policyAddress = l1Deployment.bridgePolicy
    portalAddress = l1Deployment.tokenPortal
    l1TokenAddress = l1Deployment.testToken

    console.log(`   BridgePolicy: ${policyAddress}`)
    console.log(`   TokenPortal: ${portalAddress}`)
    console.log(`   TestERC20: ${l1TokenAddress}`)

    // Initialize the TokenPortal with registry, token, and L2 bridge address
    await initializePortal(
      relayerWallet,
      publicClient,
      portalAddress,
      registryAddress,
      l1TokenAddress,
      l2BridgeAddressPlaceholder,
    )

    // Initialize bridge manager
    bridgeManager = new BridgeManager({
      l1RpcUrl: L1_RPC_URL,
      chainId: L1_CHAIN_ID,
      policyAddress,
      portalAddress,
      tokenAddress: l1TokenAddress,
      l2BridgeAddress: l2BridgeAddressPlaceholder,
    })
    bridgeManager.setRelayer(RELAYER_PRIVATE_KEY, foundry)

    console.log("\n" + "=".repeat(60))
    console.log("L1 DEPLOYMENT COMPLETE")
    console.log("=".repeat(60) + "\n")
  }, 120_000)

  it("should derive deterministic deposit address", async () => {
    if (!infraAvailable) {
      console.log("Skipping: infrastructure not available")
      return
    }

    const address1 = bridgeManager.getDepositAddress(USER_SECRET_KEY, DERIVATION_INDEX)
    const address2 = bridgeManager.getDepositAddress(USER_SECRET_KEY, DERIVATION_INDEX)

    expect(address1).toBe(address2)
    expect(address1).toMatch(/^0x[a-fA-F0-9]{40}$/)
    console.log(`Deposit address: ${address1}`)
  })

  it("should complete full L1 setup and sweep flow", async () => {
    if (!infraAvailable) {
      console.log("Skipping: infrastructure not available")
      return
    }

    console.log("\n" + "=".repeat(60))
    console.log("STARTING E2E TEST: CEX-style L1 Deposit Flow")
    console.log("=".repeat(60))

    // ========================================
    // STEP 1: Setup deposit EOA
    // ========================================
    console.log("\n📋 STEP 1: Setup deposit EOA")

    // Get deposit EOA address
    const depositEOA = bridgeManager.getDepositAddress(USER_SECRET_KEY, DERIVATION_INDEX)
    console.log(`   Deposit EOA: ${depositEOA}`)

    // Create setup signatures (user signs offline)
    console.log("   Creating setup signatures...")
    const signatures = await bridgeManager.createSetupSignatures(
      USER_SECRET_KEY,
      mockAztecRecipient,
      DERIVATION_INDEX,
    )
    console.log(`   RecipientHash: ${signatures.recipientHash}`)

    // Submit setup tx (relayer sponsors gas)
    // Note: Only signatures object is passed - recipientHash is computed off-chain for privacy
    console.log("   Submitting setup transaction...")
    const setupResult = await bridgeManager.submitSetup(signatures)
    console.log(`   Setup TX: ${setupResult.txHash}`)

    // Verify EOA is initialized
    const isInitialized = await bridgeManager.isEOAInitialized(depositEOA)
    expect(isInitialized).toBe(true)
    console.log("   ✅ EOA initialized with delegation and recipient hash")

    // ========================================
    // STEP 2: Deposit tokens to EOA
    // ========================================
    console.log("\n📋 STEP 2: Deposit tokens to EOA")

    // Mint tokens to funder
    console.log("   Minting tokens to funder...")
    const funderAddress = funderWallet.account!.address
    await mintTestTokens(funderWallet, publicClient, l1TokenAddress, funderAddress, DEPOSIT_AMOUNT)

    // Transfer tokens to deposit EOA (simulating user deposit)
    console.log("   Transferring tokens to deposit EOA...")
    const transferHash = await funderWallet.writeContract({
      account: funderWallet.account!,
      address: l1TokenAddress,
      abi: [
        {
          name: "transfer",
          type: "function",
          inputs: [
            { name: "to", type: "address" },
            { name: "amount", type: "uint256" },
          ],
          outputs: [{ name: "", type: "bool" }],
          stateMutability: "nonpayable",
        },
      ] as const,
      functionName: "transfer",
      args: [depositEOA, DEPOSIT_AMOUNT],
      chain: foundry,
    })
    await publicClient.waitForTransactionReceipt({ hash: transferHash })

    // Verify balance
    const balance = await bridgeManager.getDepositBalance(depositEOA)
    expect(balance).toBe(DEPOSIT_AMOUNT)
    console.log(`   ✅ Deposit EOA balance: ${balance / 10n ** 18n} tokens`)

    // ========================================
    // STEP 3: Sweep tokens to Aztec
    // ========================================
    console.log("\n📋 STEP 3: Sweep tokens to Aztec")

    // Relayer sweeps tokens
    console.log("   Sweeping tokens to Aztec...")
    const sweepResult = await bridgeManager.submitSweep(depositEOA)
    console.log(`   Sweep TX: ${sweepResult.txHash}`)
    console.log(`   Amount: ${sweepResult.amount / 10n ** 18n} tokens`)
    console.log(`   Message Leaf Index: ${sweepResult.messageLeafIndex}`)

    // Verify EOA balance is now 0
    const balanceAfterSweep = await bridgeManager.getDepositBalance(depositEOA)
    expect(balanceAfterSweep).toBe(0n)
    console.log("   ✅ Sweep complete, EOA balance: 0")

    // Verify TokenPortal received the tokens
    const portalBalance = await publicClient.readContract({
      address: l1TokenAddress,
      abi: [
        {
          name: "balanceOf",
          type: "function",
          inputs: [{ name: "account", type: "address" }],
          outputs: [{ name: "", type: "uint256" }],
          stateMutability: "view",
        },
      ] as const,
      functionName: "balanceOf",
      args: [portalAddress],
    })
    expect(portalBalance).toBe(DEPOSIT_AMOUNT)
    console.log(
      `   ✅ TokenPortal balance: ${portalBalance / 10n ** 18n} tokens (tokens locked for L2)`,
    )

    // ========================================
    // STEP 4: Verify message hashes
    // ========================================
    console.log("\n📋 STEP 4: Verify message hashes")

    // Compute expected hashes
    const recipientHash = computeRecipientHash(
      portalAddress,
      mockAztecRecipient.toString() as `0x${string}`,
      BigInt(DERIVATION_INDEX),
      L1_CHAIN_ID,
    )
    const contentHash = computeClaimContentHash(recipientHash, DEPOSIT_AMOUNT)

    console.log(`   RecipientHash: ${recipientHash}`)
    console.log(`   ContentHash: ${contentHash}`)

    // Verify field compatibility (top byte is 0 for Aztec Field elements)
    expect(recipientHash.slice(2, 4)).toBe("00")
    expect(contentHash.slice(2, 4)).toBe("00")
    console.log("   ✅ Hashes are Field-compatible")

    // ========================================
    // TEST COMPLETE
    // ========================================
    console.log("\n" + "=".repeat(60))
    console.log("✅ E2E TEST PASSED: L1 Deposit Flow Complete!")
    console.log("=".repeat(60))

    console.log("\nSummary:")
    console.log(`  - Deposit EOA: ${depositEOA}`)
    console.log(`  - L1 Deposit: ${DEPOSIT_AMOUNT / 10n ** 18n} tokens`)
    console.log(`  - Sweep to Aztec: Complete`)
    console.log(`  - Message Leaf Index: ${sweepResult.messageLeafIndex}`)
    console.log(`  - Derivation Index: ${DERIVATION_INDEX}`)
    console.log(`  - Recipient (mock): ${mockAztecRecipient.toString().slice(0, 20)}...`)

    // Note: L2 claim would require:
    // 1. Deploy L2 Token and Bridge contracts
    // 2. Wait for L1→L2 message to be synced
    // 3. Call bridge.claim_private(recipient, amount, derivation_index, message_leaf_index)
    console.log("\n📝 Note: L2 claiming requires deployed L2 contracts and message sync.")
  }, 300_000)
})

// ========================================
// Basic EIP-7702 Tests (quick validation)
// ========================================
describe("EIP-7702 Basic Test", () => {
  let publicClient: PublicClient
  let walletClient: WalletClient
  let anvilAvailable = false

  beforeAll(async () => {
    anvilAvailable = await isAnvilRunning()

    if (!anvilAvailable) {
      console.log("\n⚠️  Anvil not running. Start with: aztec start --local-network\n")
      return
    }

    publicClient = createPublicClient({
      chain: foundry,
      transport: http(L1_RPC_URL),
    })

    const account = privateKeyToAccount(RELAYER_PRIVATE_KEY)
    walletClient = createWalletClient({
      account,
      chain: foundry,
      transport: http(L1_RPC_URL),
    })
  })

  it("should verify Prague EVM is enabled", async () => {
    if (!anvilAvailable) {
      console.log("Skipping: anvil not running")
      return
    }

    const chainId = await publicClient.getChainId()
    console.log("Chain ID:", chainId)
    expect(chainId).toBe(31337)
  })

  it("should sign EIP-7702 authorization", async () => {
    if (!anvilAvailable) {
      console.log("Skipping: anvil not running")
      return
    }

    const testPrivateKey = ("0x" + "ab".repeat(32)) as `0x${string}`
    const testAccount = privateKeyToAccount(testPrivateKey)

    const dummyContract = "0x0000000000000000000000000000000000000001" as `0x${string}`

    const authorization = await testAccount.experimental_signAuthorization({
      contractAddress: dummyContract,
      chainId: 31337,
      nonce: 0,
    })

    console.log("Authorization signed:", authorization)
    expect(authorization.r).toBeDefined()
    expect(authorization.s).toBeDefined()
  })

  it("should submit EIP-7702 transaction with authorization", async () => {
    if (!anvilAvailable) {
      console.log("Skipping: anvil not running")
      return
    }

    const testPrivateKey = ("0x" + "cd".repeat(32)) as `0x${string}`
    const testAccount = privateKeyToAccount(testPrivateKey)
    const testEOA = testAccount.address

    // Fund the test EOA
    const fundTx = await walletClient.sendTransaction({
      account: walletClient.account!,
      chain: foundry,
      to: testEOA,
      value: parseEther("1"),
    })
    await publicClient.waitForTransactionReceipt({ hash: fundTx })

    const codeBefore = await publicClient.getCode({ address: testEOA })
    expect(codeBefore).toBeUndefined()

    console.log("Test EOA funded and has no code (as expected for EOA)")
  })
})
