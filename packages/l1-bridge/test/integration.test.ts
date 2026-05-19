/**
 * Integration tests for CREATE2 Stealth Deposit Flow
 *
 * Prerequisites:
 * - Anvil running: `anvil`
 *
 * Test flow:
 * 1. Deploy L1 contracts (MockPortal, StealthDepositFactory, MockERC20)
 * 2. Compute stealth deposit address off-chain (no tx)
 * 3. Fund the predicted address with tokens
 * 4. Relayer deploys via factory — constructor auto-sweeps to portal
 * 5. Verify tokens arrived at portal with correct recipientHash
 * 6. Test recover() flow for stuck tokens
 * 7. Test recoverETH() flow for forced ETH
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
import { readFileSync } from "fs"
import { join, dirname } from "path"
import { fileURLToPath } from "url"

import {
  mintTestTokens,
  loadArtifact,
  computeRecipientHash,
  computeClaimContentHash,
  computeSalt,
  computeDepositAddress,
  loadStealthDepositBytecode,
  deriveBaseRecoveryKeys,
  generateDeterministicRecoveryAddress,
  deriveRecoveryPrivateKey,
  generateStealthDeposit,
  deriveResolverKeys,
  extractResolverKeyNode,
  StealthDepositFactoryAbi,
  StealthDepositAbi,
} from "../src/index.js"

const __filename = fileURLToPath(import.meta.url)
const __dirname = dirname(__filename)

// Anvil default accounts (pre-funded with 10000 ETH each)
const RELAYER_PRIVATE_KEY =
  "0xac0974bec39a17e36ba4a6b4d238ff944bacb478cbed5efcae784d7bf4f2ff80" as const
const FUNDER_PRIVATE_KEY =
  "0x59c6995e998f97a5a0044966f0945389dc9e86dae88c7a8412f4603b6b78690d" as const

// Test configuration
const L1_RPC_URL = "http://127.0.0.1:8545"
const L1_CHAIN_ID = 31337n

// Deposit amount (100 tokens with 6 decimals)
const DEPOSIT_AMOUNT = 100n * 10n ** 6n

// Mock recipient (Aztec-style bytes32)
const MOCK_RECIPIENT = ("0x" + "ab".repeat(32)) as `0x${string}`

/**
 * Load a test contract artifact from Foundry test output
 */
function loadTestArtifact(testFile: string, contractName: string): { abi: any; bytecode: `0x${string}` } {
  const artifactPath = join(__dirname, "..", "out", testFile, `${contractName}.json`)
  const artifact = JSON.parse(readFileSync(artifactPath, "utf-8"))
  return {
    abi: artifact.abi,
    bytecode: artifact.bytecode.object as `0x${string}`,
  }
}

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

// ────────────────────────────────────────────────────────────────────────────
// ERC20 balanceOf helper
// ────────────────────────────────────────────────────────────────────────────
const erc20BalanceOfAbi = [
  {
    name: "balanceOf",
    type: "function",
    inputs: [{ name: "account", type: "address" }],
    outputs: [{ name: "", type: "uint256" }],
    stateMutability: "view",
  },
] as const

describe("Integration: CREATE2 Stealth Deposit Flow", () => {
  let infraAvailable = false

  // L1 Clients
  let publicClient: PublicClient
  let relayerWallet: WalletClient
  let funderWallet: WalletClient

  // Contract addresses
  let factoryAddress: `0x${string}`
  let portalAddress: `0x${string}`
  let tokenAddress: `0x${string}`

  // Stealth deposit bytecode (for off-chain address computation)
  let stealthDepositBytecode: `0x${string}`

  // Refund address (the funder acts as the refund address in tests)
  let recoveryAddress: `0x${string}`

  beforeAll(async () => {
    const anvilRunning = await isAnvilRunning()

    if (!anvilRunning) {
      console.log("\n⚠️  Anvil not running. Start with: anvil\n")
      return
    }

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
    recoveryAddress = funderAccount.address

    // Deploy MockERC20
    const mockERC20 = loadTestArtifact("StealthDeposit.t.sol", "MockERC20")
    const tokenHash = await relayerWallet.deployContract({
      account: relayerAccount,
      chain: foundry,
      abi: mockERC20.abi,
      bytecode: mockERC20.bytecode,
      args: [],
    })
    const tokenReceipt = await publicClient.waitForTransactionReceipt({ hash: tokenHash })
    tokenAddress = tokenReceipt.contractAddress!

    // Deploy MockPortal (takes token address as constructor arg)
    const mockPortal = loadTestArtifact("StealthDeposit.t.sol", "MockPortal")
    const portalHash = await relayerWallet.deployContract({
      account: relayerAccount,
      chain: foundry,
      abi: mockPortal.abi,
      bytecode: mockPortal.bytecode,
      args: [tokenAddress],
    })
    const portalReceipt = await publicClient.waitForTransactionReceipt({ hash: portalHash })
    portalAddress = portalReceipt.contractAddress!

    // Deploy StealthDepositFactory
    const factoryArtifact = loadArtifact("StealthDepositFactory")
    const factoryHash = await relayerWallet.deployContract({
      account: relayerAccount,
      chain: foundry,
      abi: factoryArtifact.abi,
      bytecode: factoryArtifact.bytecode,
      args: [],
    })
    const factoryReceipt = await publicClient.waitForTransactionReceipt({ hash: factoryHash })
    factoryAddress = factoryReceipt.contractAddress!

    // Load bytecode for off-chain address computation
    stealthDepositBytecode = loadStealthDepositBytecode()

    infraAvailable = true
  }, 120_000)

  // ── Helper: compute deposit address off-chain ─────────────────────────────

  function computeAddress(recipientHash: `0x${string}`, nonce: bigint = 0n): `0x${string}` {
    const salt = computeSalt(recipientHash, recoveryAddress, tokenAddress, nonce)
    return computeDepositAddress(
      factoryAddress,
      salt,
      recipientHash,
      recoveryAddress,
      tokenAddress,
      portalAddress,
      nonce,
      stealthDepositBytecode,
    )
  }

  // ── Helper: deploy via factory ────────────────────────────────────────────

  async function deployViaFactory(recipientHash: `0x${string}`, nonce: bigint = 0n): Promise<`0x${string}`> {
    const salt = computeSalt(recipientHash, recoveryAddress, tokenAddress, nonce)
    const txHash = await relayerWallet.writeContract({
      address: factoryAddress,
      abi: StealthDepositFactoryAbi,
      functionName: "deploy",
      args: [salt, recipientHash, recoveryAddress, tokenAddress, portalAddress, nonce],
      account: relayerWallet.account!,
      chain: foundry,
    })
    await publicClient.waitForTransactionReceipt({ hash: txHash })
    return txHash
  }

  // ── Tests ─────────────────────────────────────────────────────────────────

  it("should compute deterministic deposit address off-chain", () => {
    if (!infraAvailable) return

    const recipientHash = computeRecipientHash(portalAddress, MOCK_RECIPIENT, 0n, 0n, L1_CHAIN_ID)
    const addr1 = computeAddress(recipientHash)
    const addr2 = computeAddress(recipientHash)

    expect(addr1).toBe(addr2)
    expect(addr1).toMatch(/^0x[a-fA-F0-9]{40}$/)
  })

  it("should match off-chain address with on-chain computeAddress", async () => {
    if (!infraAvailable) return

    const recipientHash = computeRecipientHash(portalAddress, MOCK_RECIPIENT, 0n, 0n, L1_CHAIN_ID)
    const salt = computeSalt(recipientHash, recoveryAddress, tokenAddress, 0n)

    // Off-chain
    const offChain = computeAddress(recipientHash)

    // On-chain
    const onChain = await publicClient.readContract({
      address: factoryAddress,
      abi: StealthDepositFactoryAbi,
      functionName: "computeAddress",
      args: [salt, recipientHash, recoveryAddress, tokenAddress, portalAddress, 0n],
    })

    expect(offChain.toLowerCase()).toBe((onChain as string).toLowerCase())
  })

  it("should sweep tokens to portal on deploy", async () => {
    if (!infraAvailable) return

    const recipientHash = computeRecipientHash(portalAddress, MOCK_RECIPIENT, 0n, 1n, L1_CHAIN_ID)
    const depositAddr = computeAddress(recipientHash)

    // Fund the predicted address
    await mintTestTokens(funderWallet, publicClient, tokenAddress, depositAddr, DEPOSIT_AMOUNT)

    // Verify tokens are at the predicted address
    const balanceBefore = await publicClient.readContract({
      address: tokenAddress,
      abi: erc20BalanceOfAbi,
      functionName: "balanceOf",
      args: [depositAddr],
    })
    expect(balanceBefore).toBe(DEPOSIT_AMOUNT)

    // Deploy — constructor auto-sweeps
    await deployViaFactory(recipientHash)

    // Deposit address should be empty
    const balanceAfter = await publicClient.readContract({
      address: tokenAddress,
      abi: erc20BalanceOfAbi,
      functionName: "balanceOf",
      args: [depositAddr],
    })
    expect(balanceAfter).toBe(0n)

    // Portal should have received the tokens
    const portalBalance = await publicClient.readContract({
      address: tokenAddress,
      abi: erc20BalanceOfAbi,
      functionName: "balanceOf",
      args: [portalAddress],
    })
    expect(portalBalance).toBeGreaterThanOrEqual(DEPOSIT_AMOUNT)
  })

  it("should deploy with zero balance without reverting", async () => {
    if (!infraAvailable) return

    const recipientHash = computeRecipientHash(portalAddress, MOCK_RECIPIENT, 0n, 2n, L1_CHAIN_ID)

    // Deploy without funding — should not revert
    await deployViaFactory(recipientHash)

    // Just verify we didn't revert
    expect(true).toBe(true)
  })

  it("should produce correct recipientHash and contentHash for L2 claim", () => {
    if (!infraAvailable) return

    const recipientHash = computeRecipientHash(portalAddress, MOCK_RECIPIENT, 0n, 0n, L1_CHAIN_ID)
    const contentHash = computeClaimContentHash(recipientHash, DEPOSIT_AMOUNT, 0n)

    // Both should be field-compatible (top byte 0x00)
    expect(recipientHash.slice(2, 4)).toBe("00")
    expect(contentHash.slice(2, 4)).toBe("00")
  })

  it("should allow recoveryAddress to recover stuck ERC20 tokens", async () => {
    if (!infraAvailable) return

    // Use a unique recipientHash so we get a fresh contract
    const recipientHash = computeRecipientHash(portalAddress, MOCK_RECIPIENT, 0n, 10n, L1_CHAIN_ID)
    const depositAddr = computeAddress(recipientHash)

    // Deploy with no balance (just creates the contract)
    await deployViaFactory(recipientHash)

    // Simulate stuck tokens: mint tokens directly to the deployed contract
    const stuckAmount = 50n * 10n ** 6n
    await mintTestTokens(funderWallet, publicClient, tokenAddress, depositAddr, stuckAmount)

    // Verify tokens are stuck
    const stuckBalance = await publicClient.readContract({
      address: tokenAddress,
      abi: erc20BalanceOfAbi,
      functionName: "balanceOf",
      args: [depositAddr],
    })
    expect(stuckBalance).toBe(stuckAmount)

    // Record recoveryAddress balance before recovery
    const refundBalanceBefore = (await publicClient.readContract({
      address: tokenAddress,
      abi: erc20BalanceOfAbi,
      functionName: "balanceOf",
      args: [recoveryAddress],
    })) as bigint

    // Recover tokens as recoveryAddress
    const recoverHash = await funderWallet.writeContract({
      address: depositAddr,
      abi: StealthDepositAbi,
      functionName: "recover",
      args: [tokenAddress, stuckAmount],
      account: funderWallet.account!,
      chain: foundry,
    })
    await publicClient.waitForTransactionReceipt({ hash: recoverHash })

    // Deposit contract should be empty
    const afterBalance = await publicClient.readContract({
      address: tokenAddress,
      abi: erc20BalanceOfAbi,
      functionName: "balanceOf",
      args: [depositAddr],
    })
    expect(afterBalance).toBe(0n)

    // RefundAddress should have received the tokens
    const refundBalanceAfter = (await publicClient.readContract({
      address: tokenAddress,
      abi: erc20BalanceOfAbi,
      functionName: "balanceOf",
      args: [recoveryAddress],
    })) as bigint
    expect(refundBalanceAfter - refundBalanceBefore).toBe(stuckAmount)
  })

  it("should reject recover() from non-recoveryAddress", async () => {
    if (!infraAvailable) return

    const recipientHash = computeRecipientHash(portalAddress, MOCK_RECIPIENT, 0n, 11n, L1_CHAIN_ID)
    const depositAddr = computeAddress(recipientHash)

    // Deploy and send some tokens
    await deployViaFactory(recipientHash)
    await mintTestTokens(funderWallet, publicClient, tokenAddress, depositAddr, 10n * 10n ** 6n)

    // Try to recover from a different account (relayer, not recoveryAddress)
    await expect(
      relayerWallet.writeContract({
        address: depositAddr,
        abi: StealthDepositAbi,
        functionName: "recover",
        args: [tokenAddress, 10n * 10n ** 6n],
        account: relayerWallet.account!,
        chain: foundry,
      }),
    ).rejects.toThrow()
  })

  it("should allow recoveryAddress to recoverETH", async () => {
    if (!infraAvailable) return

    const recipientHash = computeRecipientHash(portalAddress, MOCK_RECIPIENT, 0n, 12n, L1_CHAIN_ID)
    const depositAddr = computeAddress(recipientHash)

    // Deploy the contract
    await deployViaFactory(recipientHash)

    // Force-send ETH via selfdestruct initcode: PUSH20<addr> SELFDESTRUCT
    // This runs as constructor code, receiving msg.value then selfdestructing to target
    const initcode = ("0x73" + depositAddr.slice(2).toLowerCase() + "ff") as `0x${string}`

    const sendETHAmount = parseEther("1")
    const forceHash = await relayerWallet.sendTransaction({
      account: relayerWallet.account!,
      chain: foundry,
      data: initcode,
      value: sendETHAmount,
    })
    await publicClient.waitForTransactionReceipt({ hash: forceHash })

    // Verify ETH arrived
    const ethBalance = await publicClient.getBalance({ address: depositAddr })
    expect(ethBalance).toBe(sendETHAmount)

    // Record recoveryAddress ETH balance before
    const recoveryEthBefore = await publicClient.getBalance({ address: recoveryAddress })

    // Recover ETH as recoveryAddress
    const recoverEthHash = await funderWallet.writeContract({
      address: depositAddr,
      abi: StealthDepositAbi,
      functionName: "recoverETH",
      args: [],
      account: funderWallet.account!,
      chain: foundry,
    })
    const recoverReceipt = await publicClient.waitForTransactionReceipt({ hash: recoverEthHash })

    // Deposit contract should have 0 ETH
    const ethAfter = await publicClient.getBalance({ address: depositAddr })
    expect(ethAfter).toBe(0n)

    // RefundAddress should have received ETH (minus gas for the tx)
    const recoveryEthAfter = await publicClient.getBalance({ address: recoveryAddress })
    const gasCost = recoverReceipt.gasUsed * recoverReceipt.effectiveGasPrice
    expect(recoveryEthAfter).toBe(recoveryEthBefore + sendETHAmount - gasCost)
  })

  it("should reject recoverETH from non-recoveryAddress", async () => {
    if (!infraAvailable) return

    const recipientHash = computeRecipientHash(portalAddress, MOCK_RECIPIENT, 0n, 13n, L1_CHAIN_ID)
    const depositAddr = computeAddress(recipientHash)

    await deployViaFactory(recipientHash)

    await expect(
      relayerWallet.writeContract({
        address: depositAddr,
        abi: StealthDepositAbi,
        functionName: "recoverETH",
        args: [],
        account: relayerWallet.account!,
        chain: foundry,
      }),
    ).rejects.toThrow()
  })

  it("should produce different deposit addresses for different recipients", () => {
    if (!infraAvailable) return

    const hash1 = computeRecipientHash(portalAddress, MOCK_RECIPIENT, 0n, 0n, L1_CHAIN_ID)
    const hash2 = computeRecipientHash(portalAddress, MOCK_RECIPIENT, 0n, 1n, L1_CHAIN_ID)

    const addr1 = computeAddress(hash1)
    const addr2 = computeAddress(hash2)

    expect(addr1).not.toBe(addr2)
  })

  it("should revert on duplicate deploy with same salt", async () => {
    if (!infraAvailable) return

    const recipientHash = computeRecipientHash(portalAddress, MOCK_RECIPIENT, 0n, 20n, L1_CHAIN_ID)

    // First deploy succeeds
    await deployViaFactory(recipientHash)

    // Second deploy with same params should revert
    await expect(deployViaFactory(recipientHash)).rejects.toThrow()
  })

  // ── E2E: Stealth refund recovery using scalar-indexed keys ──────────────

  it("should recover stuck ERC20 tokens using stealth-derived refund key", async () => {
    if (!infraAvailable) return

    // 1. User derives stealth keys + refund base keys from their secret
    const userSecret = 0xdeadbeefcafebabedeadbeefcafebabedeadbeefcafebabedeadbeefcafebaben
    const resolverKeys = deriveResolverKeys(userSecret)
    const baseRecoveryKeys = deriveBaseRecoveryKeys(userSecret)
    const resolverKeyNode = extractResolverKeyNode(resolverKeys.resolverPrivateKey)

    const nonce = 30n

    // 2. Generate stealth deposit (as the gateway would)
    const stealthDeposit = generateStealthDeposit(
      resolverKeys.resolverPublicKey,
      MOCK_RECIPIENT,
      nonce,
      portalAddress,
      L1_CHAIN_ID,
      resolverKeyNode,
    )

    // 3. Gateway computes refund address from base public key (cannot derive private key)
    const stealthRecoveryAddress = generateDeterministicRecoveryAddress(
      baseRecoveryKeys.baseRecoveryPublicKey,
      nonce,
    )

    // 4. Compute CREATE2 deposit address using stealth refund address
    const salt = computeSalt(stealthDeposit.recipientHash, stealthRecoveryAddress, tokenAddress, nonce)
    const depositAddr = computeDepositAddress(
      factoryAddress,
      salt,
      stealthDeposit.recipientHash,
      stealthRecoveryAddress,
      tokenAddress,
      portalAddress,
      nonce,
      stealthDepositBytecode,
    )

    // 5. Deploy the stealth deposit contract (no tokens — empty deploy)
    const deployHash = await relayerWallet.writeContract({
      address: factoryAddress,
      abi: StealthDepositFactoryAbi,
      functionName: "deploy",
      args: [salt, stealthDeposit.recipientHash, stealthRecoveryAddress, tokenAddress, portalAddress, nonce],
      account: relayerWallet.account!,
      chain: foundry,
    })
    await publicClient.waitForTransactionReceipt({ hash: deployHash })

    // Verify the on-chain recoveryAddress matches
    const onChainRefund = await publicClient.readContract({
      address: depositAddr,
      abi: StealthDepositAbi,
      functionName: "recoveryAddress",
    })
    expect((onChainRefund as string).toLowerCase()).toBe(stealthRecoveryAddress.toLowerCase())

    // 6. Simulate stuck tokens: send wrong tokens to the deployed contract
    const stuckAmount = 25n * 10n ** 6n
    await mintTestTokens(funderWallet, publicClient, tokenAddress, depositAddr, stuckAmount)

    // 7. User derives the refund private key (only they can do this)
    const recoveryPrivKey = deriveRecoveryPrivateKey(baseRecoveryKeys.baseRecoveryPrivateKey, nonce)
    const recoveryPrivKeyHex = `0x${recoveryPrivKey.toString(16).padStart(64, "0")}` as `0x${string}`

    // 8. Create a wallet from the refund private key and call recover()
    const refundAccount = privateKeyToAccount(recoveryPrivKeyHex)
    expect(refundAccount.address.toLowerCase()).toBe(stealthRecoveryAddress.toLowerCase())

    // Fund the refund address with ETH for gas
    const fundGasHash = await relayerWallet.sendTransaction({
      account: relayerWallet.account!,
      chain: foundry,
      to: refundAccount.address,
      value: parseEther("0.1"),
    })
    await publicClient.waitForTransactionReceipt({ hash: fundGasHash })

    // 9. Call recover() from the stealth refund address
    const refundWallet = createWalletClient({
      account: refundAccount,
      chain: foundry,
      transport: http(L1_RPC_URL),
    })

    const recoverHash = await refundWallet.writeContract({
      address: depositAddr,
      abi: StealthDepositAbi,
      functionName: "recover",
      args: [tokenAddress, stuckAmount],
      account: refundAccount,
      chain: foundry,
    })
    await publicClient.waitForTransactionReceipt({ hash: recoverHash })

    // 10. Verify: contract is empty, refund address has the tokens
    const contractBalance = await publicClient.readContract({
      address: tokenAddress,
      abi: erc20BalanceOfAbi,
      functionName: "balanceOf",
      args: [depositAddr],
    })
    expect(contractBalance).toBe(0n)

    const refundBalance = await publicClient.readContract({
      address: tokenAddress,
      abi: erc20BalanceOfAbi,
      functionName: "balanceOf",
      args: [refundAccount.address],
    })
    expect(refundBalance).toBe(stuckAmount)
  })

  it("should recover stuck ETH using stealth-derived refund key", async () => {
    if (!infraAvailable) return

    const userSecret = 0xdeadbeefcafebabedeadbeefcafebabedeadbeefcafebabedeadbeefcafebaben
    const resolverKeys = deriveResolverKeys(userSecret)
    const baseRecoveryKeys = deriveBaseRecoveryKeys(userSecret)
    const resolverKeyNode = extractResolverKeyNode(resolverKeys.resolverPrivateKey)

    const nonce = 31n

    const stealthDeposit = generateStealthDeposit(
      resolverKeys.resolverPublicKey,
      MOCK_RECIPIENT,
      nonce,
      portalAddress,
      L1_CHAIN_ID,
      resolverKeyNode,
    )

    const stealthRecoveryAddress = generateDeterministicRecoveryAddress(
      baseRecoveryKeys.baseRecoveryPublicKey,
      nonce,
    )

    const salt = computeSalt(stealthDeposit.recipientHash, stealthRecoveryAddress, tokenAddress, nonce)
    const depositAddr = computeDepositAddress(
      factoryAddress,
      salt,
      stealthDeposit.recipientHash,
      stealthRecoveryAddress,
      tokenAddress,
      portalAddress,
      nonce,
      stealthDepositBytecode,
    )

    // Deploy
    const deployHash = await relayerWallet.writeContract({
      address: factoryAddress,
      abi: StealthDepositFactoryAbi,
      functionName: "deploy",
      args: [salt, stealthDeposit.recipientHash, stealthRecoveryAddress, tokenAddress, portalAddress, nonce],
      account: relayerWallet.account!,
      chain: foundry,
    })
    await publicClient.waitForTransactionReceipt({ hash: deployHash })

    // Force-send ETH via selfdestruct initcode
    const sendETHAmount = parseEther("0.5")
    const initcode = ("0x73" + depositAddr.slice(2).toLowerCase() + "ff") as `0x${string}`
    const forceHash = await relayerWallet.sendTransaction({
      account: relayerWallet.account!,
      chain: foundry,
      data: initcode,
      value: sendETHAmount,
    })
    await publicClient.waitForTransactionReceipt({ hash: forceHash })

    // Derive refund private key and create wallet
    const recoveryPrivKey = deriveRecoveryPrivateKey(baseRecoveryKeys.baseRecoveryPrivateKey, nonce)
    const recoveryPrivKeyHex = `0x${recoveryPrivKey.toString(16).padStart(64, "0")}` as `0x${string}`
    const refundAccount = privateKeyToAccount(recoveryPrivKeyHex)

    // Fund refund address with ETH for gas
    const fundGasHash = await relayerWallet.sendTransaction({
      account: relayerWallet.account!,
      chain: foundry,
      to: refundAccount.address,
      value: parseEther("0.1"),
    })
    await publicClient.waitForTransactionReceipt({ hash: fundGasHash })

    const refundWallet = createWalletClient({
      account: refundAccount,
      chain: foundry,
      transport: http(L1_RPC_URL),
    })

    // Record balance before
    const ethBefore = await publicClient.getBalance({ address: refundAccount.address })

    // Recover ETH
    const recoverHash = await refundWallet.writeContract({
      address: depositAddr,
      abi: StealthDepositAbi,
      functionName: "recoverETH",
      args: [],
      account: refundAccount,
      chain: foundry,
    })
    const recoverReceipt = await publicClient.waitForTransactionReceipt({ hash: recoverHash })

    // Contract should be empty
    const ethAfter = await publicClient.getBalance({ address: depositAddr })
    expect(ethAfter).toBe(0n)

    // Refund address should have received ETH (minus gas)
    const gasCost = recoverReceipt.gasUsed * recoverReceipt.effectiveGasPrice
    const recoveryEthAfter = await publicClient.getBalance({ address: refundAccount.address })
    expect(recoveryEthAfter).toBe(ethBefore + sendETHAmount - gasCost)
  })

  it("should reject recover() from relayer (non-refund address) on stealth deposit", async () => {
    if (!infraAvailable) return

    const userSecret = 0xdeadbeefcafebabedeadbeefcafebabedeadbeefcafebabedeadbeefcafebaben
    const baseRecoveryKeys = deriveBaseRecoveryKeys(userSecret)
    const resolverKeys = deriveResolverKeys(userSecret)
    const resolverKeyNode = extractResolverKeyNode(resolverKeys.resolverPrivateKey)

    const nonce = 32n

    const stealthDeposit = generateStealthDeposit(
      resolverKeys.resolverPublicKey,
      MOCK_RECIPIENT,
      nonce,
      portalAddress,
      L1_CHAIN_ID,
      resolverKeyNode,
    )

    const stealthRecoveryAddress = generateDeterministicRecoveryAddress(
      baseRecoveryKeys.baseRecoveryPublicKey,
      nonce,
    )

    const salt = computeSalt(stealthDeposit.recipientHash, stealthRecoveryAddress, tokenAddress, nonce)
    const depositAddr = computeDepositAddress(
      factoryAddress,
      salt,
      stealthDeposit.recipientHash,
      stealthRecoveryAddress,
      tokenAddress,
      portalAddress,
      nonce,
      stealthDepositBytecode,
    )

    // Deploy
    const deployHash = await relayerWallet.writeContract({
      address: factoryAddress,
      abi: StealthDepositFactoryAbi,
      functionName: "deploy",
      args: [salt, stealthDeposit.recipientHash, stealthRecoveryAddress, tokenAddress, portalAddress, nonce],
      account: relayerWallet.account!,
      chain: foundry,
    })
    await publicClient.waitForTransactionReceipt({ hash: deployHash })

    // Send stuck tokens
    await mintTestTokens(funderWallet, publicClient, tokenAddress, depositAddr, 10n * 10n ** 6n)

    // Relayer (not the refund address) tries to recover — should revert
    await expect(
      relayerWallet.writeContract({
        address: depositAddr,
        abi: StealthDepositAbi,
        functionName: "recover",
        args: [tokenAddress, 10n * 10n ** 6n],
        account: relayerWallet.account!,
        chain: foundry,
      }),
    ).rejects.toThrow()
  })
})
