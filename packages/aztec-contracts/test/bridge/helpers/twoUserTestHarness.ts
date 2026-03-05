/**
 * Shared Two-User Test Harness
 *
 * Extracts the common infrastructure setup (steps 1-4) shared between
 * the email and Twitter 3-party bridge tests:
 *   1. Check infra (Anvil + Aztec)
 *   2. L1 clients + deploy L1 contracts
 *   3. Relayer backend + deploy L2 bridge (token=ZERO)
 *   4. Deploy L2 token (bridge as minter), set token, init portal
 *
 * Each test file adds its own user-specific setup (email registry / JWT
 * mocking / Twitter attestation, PXE instances, HTTP server, etc.).
 */

import { createPublicClient, createWalletClient, http } from "viem"
import { privateKeyToAccount } from "viem/accounts"
import { foundry } from "viem/chains"
import { Fr } from "@aztec/aztec.js/fields"
import { AztecAddress } from "@aztec/aztec.js/addresses"
import { createAztecNodeClient } from "@aztec/aztec.js/node"
import type { AztecNode } from "@aztec/aztec.js/node"
import type { BaseAccount } from "@aztec/aztec.js/account"
import type { SponsoredFeePaymentMethod } from "@aztec/aztec.js/fee"
import type { ContractInstanceWithAddress } from "@aztec/aztec.js/contracts"
import type { FieldLike } from "@aztec/aztec.js/abi"
import { expect } from "vitest"

import {
  deployBridgeContracts,
  initializePortal,
  mintTestTokens,
} from "../../../../l1-bridge/src/index.js"
import { ContractService, TokenService, TokenContract } from "@obsidion/sdk"
import { createRelayerBackend } from "../../../../backend/bridge-relayer/src/createRelayerBackend.js"
import type { BridgeService } from "../../../../backend/bridge-relayer/src/BridgeService.js"
import type { ObsidionWalletBackend } from "../../../../backend/src/ObsidionWalletBackend.js"
import { deployTestToken } from "../../utils/helper.js"
import type { ObsidionWalletTest } from "../../../src/obsidion/ObsidionWalletTest.js"

// ── Constants ─────────────────────────────────────────────────────────────────

export const RELAYER_PRIVATE_KEY =
  "0xac0974bec39a17e36ba4a6b4d238ff944bacb478cbed5efcae784d7bf4f2ff80" as const
export const ALICE_FUNDER_KEY =
  "0x59c6995e998f97a5a0044966f0945389dc9e86dae88c7a8412f4603b6b78690d" as const
export const BOB_FUNDER_KEY =
  "0x5de4111afa1a4b94908f83103eb1f1706367c2e68ca870fc3fb9a804cdab365a" as const

export const L1_RPC_URL = "http://localhost:8545"
export const AZTEC_NODE_URL = "http://localhost:8080"
export const L1_CHAIN_ID = 31337n
export const DEPOSIT_AMOUNT = 50n * 10n ** 18n // 50 tokens

// ── Minimal ABIs ──────────────────────────────────────────────────────────────

export const BALANCE_OF_ABI = [
  {
    name: "balanceOf",
    type: "function",
    inputs: [{ name: "account", type: "address" }],
    outputs: [{ name: "", type: "uint256" }],
    stateMutability: "view",
  },
] as const

export const ERC20_TRANSFER_ABI = [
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
] as const

// ── Polling helper ────────────────────────────────────────────────────────────

export async function pollJob(
  baseUrl: string,
  path: string,
  timeoutMs = 300_000,
): Promise<Record<string, unknown>> {
  const deadline = Date.now() + timeoutMs
  while (Date.now() < deadline) {
    const res = await fetch(`${baseUrl}/${path}`)
    const data = (await res.json()) as Record<string, unknown>
    if (data.status === "done") return data
    if (data.status === "failed") throw new Error(`Job failed: ${data.error}`)
    await new Promise((r) => setTimeout(r, 2000))
  }
  throw new Error(`Timed out polling ${path}`)
}

// ── Infrastructure checks ─────────────────────────────────────────────────────

export async function isAnvilRunning(): Promise<boolean> {
  try {
    await createPublicClient({ chain: foundry, transport: http(L1_RPC_URL) }).getChainId()
    return true
  } catch {
    return false
  }
}

export async function isAztecRunning(): Promise<boolean> {
  try {
    await createAztecNodeClient(AZTEC_NODE_URL).getNodeInfo()
    return true
  } catch {
    return false
  }
}

// ── Shared infra context ──────────────────────────────────────────────────────

export interface TwoUserInfraContext {
  infraAvailable: boolean
  // L1
  publicClient: any
  relayerL1Wallet: any
  // Aztec
  aztecNode: AztecNode
  relayerBackend: ObsidionWalletBackend
  adminAccount: BaseAccount
  adminFeePaymentMethod: SponsoredFeePaymentMethod
  // Services
  bridgeService: BridgeService
  contractService: ContractService
  // Contracts
  l2Token: TokenContract
  tokenDeploy: { instance: any; artifact: any }
  // Addresses
  policyAddress: `0x${string}`
  portalAddress: `0x${string}`
  l1TokenAddress: `0x${string}`
  registryAddress: `0x${string}`
  l2TokenAddress: AztecAddress
  l2BridgeAddress: AztecAddress
}

/**
 * Sets up all shared infrastructure for two-user bridge tests (steps 1-4).
 *
 * Returns a context object. If local infra is not running, returns
 * `{ infraAvailable: false }` so tests can bail early.
 */
export async function setupTwoUserInfra(): Promise<TwoUserInfraContext> {
  const [anvilRunning, aztecRunning] = await Promise.all([isAnvilRunning(), isAztecRunning()])

  if (!anvilRunning || !aztecRunning) {
    console.log("\n  Infrastructure not available.")
    console.log("   Start with: aztec start --local-network\n")
    return { infraAvailable: false } as TwoUserInfraContext
  }

  console.log("\n" + "=".repeat(60))
  console.log("INITIALIZING SHARED INFRASTRUCTURE")
  console.log("=".repeat(60))

  // ── L1 clients ────────────────────────────────────────────────────────────

  const publicClient = createPublicClient({ chain: foundry, transport: http(L1_RPC_URL) })

  // ── STEP 1: Deploy L1 contracts ───────────────────────────────────────────
  console.log("\n" + "=".repeat(60))
  console.log("STEP 1: Deploy L1 contracts")
  console.log("=".repeat(60))

  const aztecNode = createAztecNodeClient(AZTEC_NODE_URL)
  const nodeInfo = await aztecNode.getNodeInfo()
  const registryAddress = nodeInfo.l1ContractAddresses.registryAddress.toString() as `0x${string}`

  const relayerAccount = privateKeyToAccount(RELAYER_PRIVATE_KEY)
  const relayerL1Wallet = createWalletClient({
    account: relayerAccount,
    chain: foundry,
    transport: http(L1_RPC_URL),
  })

  const l1Deployment = await deployBridgeContracts(
    relayerL1Wallet as any,
    publicClient as any,
    registryAddress,
  )
  const policyAddress = l1Deployment.bridgePolicy
  const portalAddress = l1Deployment.tokenPortal
  const l1TokenAddress = l1Deployment.testToken

  // ── STEP 2: Create relayer backend via helper ─────────────────────────────
  console.log("\n" + "=".repeat(60))
  console.log("STEP 2: Create relayer backend + deploy L2 bridge")
  console.log("=".repeat(60))

  const relayer = await createRelayerBackend({
    aztecNodeUrl: AZTEC_NODE_URL,
    relayerPrivateKey: RELAYER_PRIVATE_KEY,
    l1RpcUrl: L1_RPC_URL,
    l1ChainId: L1_CHAIN_ID,
    l1Chain: foundry,
    policyAddress,
    portalAddress,
    tokenAddress: l1TokenAddress,
    dataDirectory: "pxe-relayer-backend",
  })
  const relayerBackend = relayer.backend
  const adminAccount = relayer.adminAccount
  const adminFeePaymentMethod = relayer.sponsoredFeePaymentMethod
  const bridgeService = relayer.bridgeService
  const contractService = relayer.contractService

  const l2Bridge = await bridgeService.deployL2Bridge(
    { tokenAddress: AztecAddress.ZERO, portalAddress },
    { from: adminAccount.getAddress(), fee: { paymentMethod: adminFeePaymentMethod } },
  )
  const l2BridgeAddress = l2Bridge.address
  console.log(`   L2 Bridge: ${l2BridgeAddress.toString()}`)

  // ── STEP 3: Deploy L2 token (bridge as minter) ───────────────────────────
  console.log("\n" + "=".repeat(60))
  console.log("STEP 3: Deploy L2 token")
  console.log("=".repeat(60))

  const tokenDeploy = await deployTestToken(
    relayerBackend as unknown as ObsidionWalletTest,
    adminAccount.getAddress(),
    l2BridgeAddress,
    adminAccount.getAddress(),
    0n,
    undefined,
    "BridgeTestToken",
    "BTT",
    18n,
    { from: adminAccount.getAddress(), fee: { paymentMethod: adminFeePaymentMethod } },
  )
  const l2TokenAddress = tokenDeploy.contract.address
  const l2Token = tokenDeploy.contract
  console.log(`   L2 Token: ${l2TokenAddress.toString()}`)

  // ── STEP 4: Set token on bridge + initialize L1 portal ────────────────────
  console.log("\n" + "=".repeat(60))
  console.log("STEP 4: Set token + initialize L1 portal")
  console.log("=".repeat(60))

  await bridgeService.setToken(l2TokenAddress, {
    from: adminAccount.getAddress(),
    fee: { paymentMethod: adminFeePaymentMethod },
  })
  await initializePortal(
    relayerL1Wallet as any,
    publicClient as any,
    portalAddress,
    registryAddress,
    l1TokenAddress,
    l2BridgeAddress.toString() as `0x${string}`,
  )
  bridgeService.getBridgeManager().setL2BridgeAddress(l2BridgeAddress.toString() as `0x${string}`)
  console.log("   Portal initialized")

  console.log("\n" + "=".repeat(60))
  console.log("SHARED INFRASTRUCTURE COMPLETE")
  console.log("=".repeat(60) + "\n")

  return {
    infraAvailable: true,
    publicClient,
    relayerL1Wallet,
    aztecNode,
    relayerBackend,
    adminAccount,
    adminFeePaymentMethod,
    bridgeService,
    contractService,
    l2Token,
    tokenDeploy: { instance: tokenDeploy.instance, artifact: tokenDeploy.artifact },
    policyAddress,
    portalAddress,
    l1TokenAddress,
    registryAddress,
    l2TokenAddress,
    l2BridgeAddress,
  }
}

// ── Shared per-user types ─────────────────────────────────────────────────────

/**
 * Base depositor context shared between email and Twitter tests.
 * Email tests extend this with `registry_address` in paylinkArgs.
 */
export interface DepositorCtxBase {
  name: string
  secretKey: Fr
  derivationIndex: number
  wallet: ObsidionWalletTest
  account: BaseAccount
  sponsoredFeePaymentMethod: SponsoredFeePaymentMethod
  funderWallet: any
  paylinkSecret: Fr
  paylinkAddress: AztecAddress
  paylinkInstance: ContractInstanceWithAddress
  depositEOA: `0x${string}`
  paylinkArgs: {
    amount: bigint
    hash: FieldLike
    token: AztecAddress
    from_claimable: bigint
    until_claimable: bigint
  }
}

/** Claimer context (Bob) — no paylink creation, claims an existing paylink */
export interface ClaimerCtxBase {
  name: string
  wallet: ObsidionWalletTest
  account: BaseAccount
  sponsoredFeePaymentMethod: SponsoredFeePaymentMethod
  funderWallet: any
}

/** Info passed from depositor to claimer about the paylink */
export interface PaylinkInfoBase {
  paylinkAddress: AztecAddress
  paylinkSecret: Fr
  paylinkInstance: ContractInstanceWithAddress
}

// ── Shared deposit helper ─────────────────────────────────────────────────────

/**
 * Runs the deposit flow for a user:
 *   1. POST /setup  — relayer registers deposit EOA
 *   2. Fund deposit EOA on L1
 *   3. GET /balance — verify via relayer
 *   4. POST /sweep  — relayer sweeps L1 → L2 into paylink
 *   5. Verify L2 paylink balance
 *
 * @param sweepBodyExtra  Additional fields for the sweep body.
 *   Email tests pass `{ registryAddress }`.
 *   Twitter tests pass `{ paylinkType }`.
 */
export async function runDeposit(opts: {
  baseUrl: string
  paylinkType: "l1TwitterTLS" | "l1SendToEmail" | "paylinkEmail"
  user: DepositorCtxBase
  publicClient: any
  l1TokenAddress: `0x${string}`
  l2Token: TokenContract
  bridgeService: BridgeService
  senderHash: FieldLike
  l1SenderAddress: `0x${string}`
  sweepBodyExtra?: Record<string, string>
}): Promise<void> {
  const {
    baseUrl,
    paylinkType,
    user,
    publicClient,
    l1TokenAddress,
    l2Token,
    bridgeService,
    senderHash,
    l1SenderAddress,
    sweepBodyExtra,
  } = opts

  console.log("\n" + "=".repeat(60))
  console.log(`DEPOSIT: ${user.name}`)
  console.log("=".repeat(60))

  // ── 1. POST /setup ────────────────────────────────────────────────────────
  console.log(`\n[${user.name}] POST /setup`)
  const signatures = await bridgeService.createSetupSignatures(
    user.secretKey,
    user.paylinkAddress,
    user.derivationIndex,
  )
  const setupRes = await fetch(`${baseUrl}/setup`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(signatures, (_, v) => (typeof v === "bigint" ? v.toString() : v)),
  })
  expect(setupRes.status).toBe(200)
  const setupData = (await setupRes.json()) as {
    eoaAddress: string
    recipientHash: string
    txHash: string
  }
  expect(setupData.eoaAddress).toBe(user.depositEOA)
  console.log(`   Setup TX: ${setupData.txHash}`)
  expect(await bridgeService.isEOAInitialized(user.depositEOA)).toBe(true)

  // ── 2. Fund deposit EOA on L1 ─────────────────────────────────────────────
  console.log(`\n[${user.name}] Fund L1 deposit EOA`)
  await mintTestTokens(
    user.funderWallet,
    publicClient,
    l1TokenAddress,
    user.funderWallet.account.address,
    DEPOSIT_AMOUNT,
  )
  const transferHash = await user.funderWallet.writeContract({
    address: l1TokenAddress,
    abi: ERC20_TRANSFER_ABI,
    functionName: "transfer",
    args: [user.depositEOA, DEPOSIT_AMOUNT],
  })
  await publicClient.waitForTransactionReceipt({ hash: transferHash })
  console.log(`   Funded ${DEPOSIT_AMOUNT / 10n ** 18n} tokens`)

  // ── 3. GET /balance ───────────────────────────────────────────────────────
  console.log(`\n[${user.name}] GET /balance`)
  const balRes = await fetch(`${baseUrl}/balance/${user.depositEOA}`)
  expect(balRes.status).toBe(200)
  const balData = (await balRes.json()) as { balance: string }
  expect(balData.balance).toBe(DEPOSIT_AMOUNT.toString())
  console.log(`   Balance confirmed: ${balData.balance}`)

  // ── 4. POST /sweep — relayer sweeps L1 → L2 into paylink ─────────────────
  console.log(`\n[${user.name}] POST /sweep`)
  const initialL2Balance = await l2Token.methods
    .balance_of_private(user.paylinkAddress)
    .simulate({ from: user.paylinkAddress })

  const sweepBody: Record<string, string | boolean | number> = {
    eoaAddress: user.depositEOA,
    recipient: user.paylinkAddress.toString(),
    derivationIndex: user.derivationIndex,
    claimPrivate: true,
    commitment: user.paylinkArgs.hash.toString(),
    fromClaimable: user.paylinkArgs.from_claimable.toString(),
    untilClaimable: user.paylinkArgs.until_claimable.toString(),
    paylinkSecret: user.paylinkSecret.toString(),
    paylinkAmount: user.paylinkArgs.amount.toString(),
    paylinkToken: user.paylinkArgs.token.toString(),
    paylinkType,
    senderHash: senderHash.toString(),
    l1SenderAddress,
    ...sweepBodyExtra,
  }

  const sweepRes = await fetch(`${baseUrl}/sweep`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(sweepBody),
  })
  expect(sweepRes.status).toBe(200)
  const sweepData = (await sweepRes.json()) as { jobId: string; status: string }
  expect(sweepData.status).toBe("pending")

  console.log(`   Sweep job: ${sweepData.jobId} — polling...`)
  const sweepResult = await pollJob(baseUrl, `sweep/${sweepData.jobId}`)
  const sweepResultData = sweepResult.result as { amount: string }
  expect(sweepResultData.amount).toBe(DEPOSIT_AMOUNT.toString())

  // ── 5. Verify L2 paylink balance ──────────────────────────────────────────
  const finalL2Balance = await l2Token.methods
    .balance_of_private(user.paylinkAddress)
    .simulate({ from: user.paylinkAddress })
  expect(finalL2Balance).toBe(initialL2Balance + DEPOSIT_AMOUNT)
  console.log(`   L2 paylink balance: ${finalL2Balance / 10n ** 18n} tokens`)
  expect(await bridgeService.getDepositBalance(user.depositEOA)).toBe(0n)
  console.log(`   L1 deposit EOA empty`)
}
