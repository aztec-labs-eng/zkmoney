/**
 * Shared Bridge Test Harness
 *
 * Extracts common infrastructure setup for L1→L2 bridge E2E tests.
 * Both the email (spme) and Twitter bridge tests share the same:
 *  - L1 client setup (publicClient, relayerWallet, funderWallet)
 *  - Aztec node + ObsidionWalletBackend creation
 *  - SponsoredFPC registration + admin account
 *  - ContractService initialization
 *  - L1 contract deployment (deployBridgeContracts)
 *  - L2 Bridge deployment + L2 Token deployment
 *  - Portal initialization + token service creation
 */

import { createPublicClient, createWalletClient, http } from "viem"
import { privateKeyToAccount } from "viem/accounts"
import { foundry } from "viem/chains"
import { Fr } from "@aztec/aztec.js/fields"
import { AztecAddress } from "@aztec/aztec.js/addresses"
import { createAztecNodeClient } from "@aztec/aztec.js/node"
import { SponsoredFeePaymentMethod } from "@aztec/aztec.js/fee"
import type { AztecNode } from "@aztec/aztec.js/node"
import type { BaseAccount } from "@aztec/aztec.js/account"
import { getInitialTestAccountsData } from "@aztec/accounts/testing"
import { SponsoredFPCContractArtifact } from "@aztec/noir-contracts.js/SponsoredFPC"
import { deployTestToken } from "../../../../aztec-contracts/test/utils/helper.js"

import { deployBridgeContracts, initializePortal } from "@obsidion/l1-bridge"
import {
  getSponsoredFPCInstance,
  ContractService,
  NodeContractServiceStorage,
  CONTRACT_SERVICE_VERSION,
  TokenService,
  DEFAULT_CONTRACTS,
  TokenContract,
} from "@obsidion/sdk"
import { Contract } from "@aztec/aztec.js/contracts"
import { ObsidionWalletBackend } from "../../../src/ObsidionWalletBackend.js"
import { BridgeService, type BridgeServiceConfig } from "../../src/BridgeService.js"
import type { FieldLike } from "@aztec/aztec.js/abi"
import type { ObsidionWalletTest } from "../../../../aztec-contracts/src/obsidion/ObsidionWalletTest.js"
import { Schnorr } from "@aztec/foundation/crypto/schnorr"
import { GrumpkinScalar } from "@aztec/foundation/curves/grumpkin"
import { AuthWitness, computeAuthWitMessageHash } from "@aztec/aztec.js/authorization"
import { deriveMasterIncomingViewingSecretKey } from "@aztec/stdlib/keys"

// ─── Constants ───────────────────────────────────────────────────────────────

/** Anvil default account #0 (pre-funded with 10000 ETH) */
export const RELAYER_PRIVATE_KEY =
  "0xac0974bec39a17e36ba4a6b4d238ff944bacb478cbed5efcae784d7bf4f2ff80" as const
/** Anvil default account #1 */
export const FUNDER_PRIVATE_KEY =
  "0x59c6995e998f97a5a0044966f0945389dc9e86dae88c7a8412f4603b6b78690d" as const

export const L1_RPC_URL = "http://localhost:8545"
export const AZTEC_NODE_URL = "http://localhost:8080"
export const L1_CHAIN_ID = 31337n

/** Deposit amount: 100 tokens with 18 decimals */
export const DEPOSIT_AMOUNT = 100n * 10n ** 18n

export const balanceOfAbi = [
  {
    name: "balanceOf",
    type: "function",
    inputs: [{ name: "account", type: "address" }],
    outputs: [{ name: "", type: "uint256" }],
    stateMutability: "view",
  },
] as const

// ─── Types ───────────────────────────────────────────────────────────────────

export interface BridgeTestContext {
  infraAvailable: boolean
  // L1
  publicClient: any
  relayerWallet: any
  funderWallet: any
  // Aztec
  aztecNode: AztecNode
  obsidionWallet: ObsidionWalletBackend
  adminAccount: BaseAccount
  // Services
  contractService: ContractService
  tokenService: TokenService
  bridgeService: BridgeService
  sponsoredFeePaymentMethod: SponsoredFeePaymentMethod
  // Contracts
  l2Token: TokenContract
  // Addresses
  policyAddress: `0x${string}`
  portalAddress: `0x${string}`
  l1TokenAddress: `0x${string}`
  registryAddress: `0x${string}`
  l2TokenAddress: AztecAddress
  l2BridgeAddress: AztecAddress
}

// ─── Helpers ─────────────────────────────────────────────────────────────────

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

async function isAztecRunning(): Promise<boolean> {
  try {
    const node = createAztecNodeClient(AZTEC_NODE_URL)
    await node.getNodeInfo()
    return true
  } catch {
    return false
  }
}

// ─── Setup ───────────────────────────────────────────────────────────────────

/**
 * Sets up the full L1 + L2 bridge infrastructure shared by all bridge tests.
 *
 * Returns a context object with all clients, services, contracts, and addresses.
 * If local infrastructure (Anvil + Aztec sandbox) is not running, returns a
 * context with `infraAvailable = false` so tests can bail early.
 */
export async function setupBridgeTestInfra(): Promise<BridgeTestContext> {
  // Check infrastructure
  const [anvilRunning, aztecRunning] = await Promise.all([isAnvilRunning(), isAztecRunning()])

  if (!anvilRunning || !aztecRunning) {
    console.log("\n  Infrastructure not available.")
    console.log("   Start with: aztec start --local-network\n")
    return { infraAvailable: false } as BridgeTestContext
  }

  console.log("\n" + "=".repeat(60))
  console.log("INITIALIZING INFRASTRUCTURE")
  console.log("=".repeat(60))

  // ── L1 clients ────────────────────────────────────────────────────────────
  const publicClient = createPublicClient({
    chain: foundry,
    transport: http(L1_RPC_URL),
  })

  const relayerAccount = privateKeyToAccount(RELAYER_PRIVATE_KEY)
  const relayerWallet = createWalletClient({
    account: relayerAccount,
    chain: foundry,
    transport: http(L1_RPC_URL),
  })

  const funderAccount = privateKeyToAccount(FUNDER_PRIVATE_KEY)
  const funderWallet = createWalletClient({
    account: funderAccount,
    chain: foundry,
    transport: http(L1_RPC_URL),
  })

  // ── Aztec wallet ──────────────────────────────────────────────────────────
  const aztecNode = createAztecNodeClient(AZTEC_NODE_URL)
  const nodeInfo = await aztecNode.getNodeInfo()
  const registryAddress = nodeInfo.l1ContractAddresses.registryAddress.toString() as `0x${string}`
  console.log(`   Aztec registry: ${registryAddress}`)

  const obsidionWallet = await ObsidionWalletBackend.create(aztecNode, {
    dataDirectory: `pxe-bridge-test-${Date.now()}`,
  })

  // ── Sponsored FPC ─────────────────────────────────────────────────────────
  const sponsoredFPCInstance = await getSponsoredFPCInstance()
  await obsidionWallet.pxe.registerContract({
    instance: sponsoredFPCInstance,
    artifact: SponsoredFPCContractArtifact,
  })
  const sponsoredFeePaymentMethod = new SponsoredFeePaymentMethod(sponsoredFPCInstance.address)
  console.log(`   Sponsored FPC: ${sponsoredFPCInstance.address.toString()}`)

  // ── Admin account ─────────────────────────────────────────────────────────
  const accountsData = await getInitialTestAccountsData()
  const deployerData = accountsData[0]
  const { account: adminAccount } = await obsidionWallet.createAdminAccount(
    deployerData.secret,
    deployerData.salt,
    undefined,
    sponsoredFeePaymentMethod,
  )
  console.log(`   Admin account: ${adminAccount.getAddress().toString()}`)

  // ── ContractService ───────────────────────────────────────────────────────
  const storage = new NodeContractServiceStorage(CONTRACT_SERVICE_VERSION, "sandbox")
  const contractService = ContractService.getInstance(
    storage,
    aztecNode,
    obsidionWallet.pxe,
    "sandbox",
    {
      useHardcodedArtifact: true,
      useLocalArtifactForToken: true,
    },
  )

  // ── STEP 1: Deploy L1 contracts ───────────────────────────────────────────
  console.log("\n" + "=".repeat(60))
  console.log("DEPLOYING L1 CONTRACTS (without initialization)")
  console.log("=".repeat(60))

  const l1Deployment = await deployBridgeContracts(
    relayerWallet as any,
    publicClient as any,
    registryAddress,
  )
  const policyAddress = l1Deployment.bridgePolicy
  const portalAddress = l1Deployment.tokenPortal
  const l1TokenAddress = l1Deployment.testToken

  console.log(`   BridgePolicy: ${policyAddress}`)
  console.log(`   TokenPortal: ${portalAddress}`)
  console.log(`   TestERC20: ${l1TokenAddress}`)

  // ── STEP 2: Deploy L2 Bridge (token=ZERO initially) ───────────────────────
  console.log("\n" + "=".repeat(60))
  console.log("DEPLOYING L2 BRIDGE (with token=ZERO initially)")
  console.log("=".repeat(60))

  const l2BridgePlaceholder = ("0x" + "00".repeat(32)) as `0x${string}`

  const bridgeServiceConfig: BridgeServiceConfig = {
    l1Config: {
      l1RpcUrl: L1_RPC_URL,
      chainId: L1_CHAIN_ID,
      policyAddress,
      portalAddress,
      tokenAddress: l1TokenAddress,
      l2BridgeAddress: l2BridgePlaceholder,
    },
    relayerPrivateKey: RELAYER_PRIVATE_KEY,
    l1Chain: foundry,
    l1ChainId: L1_CHAIN_ID,
    l2TimeoutSeconds: 300,
    isSandbox: true,
  }

  const bridgeService = new BridgeService(bridgeServiceConfig, obsidionWallet, adminAccount)

  console.log("   Deploying L2 Bridge via BridgeService (token=ZERO)...")
  const l2Bridge = await bridgeService.deployL2Bridge(
    {
      tokenAddress: AztecAddress.ZERO,
      portalAddress,
    },
    { from: adminAccount.getAddress(), fee: { paymentMethod: sponsoredFeePaymentMethod } },
  )
  const l2BridgeAddress = l2Bridge.address
  console.log(`   L2 Bridge: ${l2BridgeAddress.toString()}`)

  // ── STEP 3: Deploy L2 Token (bridge as minter) ────────────────────────────
  console.log("\n" + "=".repeat(60))
  console.log("DEPLOYING L2 TOKEN CONTRACT (with bridge as minter)")
  console.log("=".repeat(60))

  const tokenDeploy = await deployTestToken(
    obsidionWallet as unknown as ObsidionWalletTest,
    adminAccount.getAddress(),
    l2BridgeAddress,
    adminAccount.getAddress(),
    0n,
    undefined,
    "BridgeTestToken",
    "BTT",
    18n,
    {
      from: adminAccount.getAddress(),
      fee: { paymentMethod: sponsoredFeePaymentMethod },
    },
  )

  const l2TokenAddress = tokenDeploy.contract.address
  const l2Token = tokenDeploy.contract
  console.log(`   L2 Token: ${l2TokenAddress.toString()}`)

  // ── STEP 4: Set token on bridge + initialize L1 portal ────────────────────
  console.log("\n" + "=".repeat(60))
  console.log("SETTING TOKEN ON BRIDGE & INITIALIZING L1 PORTAL")
  console.log("=".repeat(60))

  console.log("   Setting token on bridge...")
  await bridgeService.setToken(l2TokenAddress, {
    from: adminAccount.getAddress(),
    fee: { paymentMethod: sponsoredFeePaymentMethod },
  })
  console.log("   Token set on bridge")

  console.log("   Initializing L1 TokenPortal with L2 bridge address...")
  await initializePortal(
    relayerWallet as any,
    publicClient as any,
    portalAddress,
    registryAddress,
    l1TokenAddress,
    l2BridgeAddress.toString() as `0x${string}`,
  )

  bridgeService.getBridgeManager().setL2BridgeAddress(l2BridgeAddress.toString() as `0x${string}`)

  // ── TokenService ──────────────────────────────────────────────────────────
  const tokenService = await TokenService.create(obsidionWallet, adminAccount)

  console.log("   Bridge service initialized")
  console.log("\n" + "=".repeat(60))
  console.log("INITIALIZATION COMPLETE")
  console.log("=".repeat(60) + "\n")

  return {
    infraAvailable: true,
    publicClient,
    relayerWallet,
    funderWallet,
    aztecNode,
    obsidionWallet,
    adminAccount,
    contractService,
    tokenService,
    bridgeService,
    sponsoredFeePaymentMethod,
    l2Token,
    policyAddress,
    portalAddress,
    l1TokenAddress,
    registryAddress,
    l2TokenAddress,
    l2BridgeAddress,
  }
}

// ─── Shared Utilities ────────────────────────────────────────────────────────

/**
 * Create a burn_private AuthWitness for a paylink contract.
 *
 * Both email and Twitter paylink contracts implement `verify_private_authwit`
 * using ivpk_m derived from the paylink secret. This helper builds the Schnorr
 * signature that satisfies that check.
 */
export async function createBurnAuthwit(
  ctx: BridgeTestContext,
  paylinkAddress: AztecAddress,
  paylinkSecret: Fr,
  amount: bigint,
): Promise<AuthWitness> {
  const tokenArtifact = await ctx.contractService.getArtifactForContract(DEFAULT_CONTRACTS.USDC)
  const tokenContract = Contract.at(ctx.l2TokenAddress, tokenArtifact, ctx.obsidionWallet)
  const burnCall = tokenContract.methods.burn_private(paylinkAddress, amount, 0)
  const chainInfo = await ctx.obsidionWallet.getChainInfo()
  const messageHash = await computeAuthWitMessageHash(
    { caller: ctx.l2BridgeAddress, action: burnCall },
    chainInfo,
  )
  const signingKey = GrumpkinScalar.fromBuffer(
    deriveMasterIncomingViewingSecretKey(paylinkSecret).toBuffer(),
  )
  const schnorr = new Schnorr()
  const signature = await schnorr.constructSignature(messageHash.toBuffer(), signingKey)
  return new AuthWitness(messageHash, [...signature.toBuffer()])
}
