/**
 * Auto-Refund Integration Test
 *
 * Tests the L2Refunder + RefundScheduler flow for expired paylinks.
 * Creates a paylink with PAST timestamps, sweeps funds into it, then
 * triggers the RefundScheduler to detect the expired paylink and refund
 * the deposit back to L1.
 *
 * Flow:
 *   beforeAll  – deploy L1+L2 infra, create expired paylink, start HTTP server
 *   test 1     – POST /setup  (register deposit EOA)
 *   test 2     – Fund deposit EOA (mint + transfer L1 tokens)
 *   test 3     – POST /sweep with past timestamps
 *   test 4     – GET /paylinks (verify tracked as "active")
 *   test 5     – Refund expired paylink (tick scheduler, verify L1 balance)
 *   afterAll   – stop scheduler, close HTTP server
 *
 * Prerequisites:
 *   aztec start --local-network
 */

import { describe, it, expect, beforeAll, afterAll } from "vitest"
import type { Server } from "http"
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
import { poseidon2Hash } from "@zkpassport/poseidon2"
import { deployTestToken } from "../../../aztec-contracts/test/utils/helper.js"

import { deployBridgeContracts, initializePortal, mintTestTokens } from "@obsidion/l1-bridge"
import {
  getSponsoredFPCInstance,
  ContractService,
  NodeContractServiceStorage,
  CONTRACT_SERVICE_VERSION,
  PaylinkService,
  EmailRegistryService,
  TokenService,
  DEFAULT_CONTRACTS,
  TokenContract,
} from "@obsidion/sdk"
import {
  getContractInstanceFromInstantiationParams,
  type ContractInstanceWithAddress,
} from "@aztec/aztec.js/contracts"
import { ObsidionWalletBackend } from "../../src/ObsidionWalletBackend.js"
import { BridgeService, type BridgeServiceConfig } from "../src/BridgeService.js"
import { deriveKeys } from "@aztec/aztec.js/keys"
import type { FieldLike } from "@aztec/aztec.js/abi"
import {
  createJwtPayload,
  setupJwtMocking,
} from "../../../aztec-contracts/test/utils/email.js"
import type { ObsidionWalletTest } from "../../../aztec-contracts/src/obsidion/ObsidionWalletTest.js"

import { createApp } from "../app.js"
import { L2Refunder } from "../src/L2Refunder.js"
import { RefundScheduler } from "../src/RefundScheduler.js"
import { relayerState } from "../src/RelayerState.js"

// ── Constants ─────────────────────────────────────────────────────────────────

const RELAYER_PRIVATE_KEY =
  "0xac0974bec39a17e36ba4a6b4d238ff944bacb478cbed5efcae784d7bf4f2ff80" as const
const FUNDER_PRIVATE_KEY =
  "0x59c6995e998f97a5a0044966f0945389dc9e86dae88c7a8412f4603b6b78690d" as const

const L1_RPC_URL = "http://localhost:8545"
const AZTEC_NODE_URL = "http://localhost:8080"
const L1_CHAIN_ID = 31337n

const DEPOSIT_AMOUNT = 100n * 10n ** 18n

// ── Polling helper ────────────────────────────────────────────────────────────

async function pollJob(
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

async function isAnvilRunning(): Promise<boolean> {
  try {
    const client = createPublicClient({ chain: foundry, transport: http(L1_RPC_URL) })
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

// ── Test suite ────────────────────────────────────────────────────────────────

describe("E2E: Auto-refund of expired L1 paylinks", () => {
  let infraAvailable = false

  // L1 clients
  let publicClient: any
  let relayerWallet: any
  let funderWallet: any

  // Aztec infra
  let aztecNode: AztecNode
  let obsidionWallet: ObsidionWalletBackend
  let adminAccount: BaseAccount
  let sponsoredFeePaymentMethod: SponsoredFeePaymentMethod

  // L1 addresses
  let policyAddress: `0x${string}`
  let portalAddress: `0x${string}`
  let l1TokenAddress: `0x${string}`
  let registryAddress: `0x${string}`

  // L2 addresses / contracts
  let l2TokenAddress: AztecAddress
  let l2BridgeAddress: AztecAddress
  let emailRegistryAddress: AztecAddress
  let paylinkAddress: AztecAddress
  let paylinkInstance: ContractInstanceWithAddress
  let paylinkSecret: Fr
  let l2Token: TokenContract

  // Services
  let bridgeService: BridgeService
  let emailRegistryService: EmailRegistryService
  let paylinkService: PaylinkService
  let tokenService: TokenService
  let contractService: ContractService

  // JWT mocking
  let restoreJwtFetch: (() => void) | undefined

  // Paylink args — uses PAST timestamps
  let paylinkArgs: {
    amount: bigint
    hash: FieldLike
    token: AztecAddress
    from_claimable: bigint
    until_claimable: bigint
    registry_address: AztecAddress
  }

  // Sender hash for refund verification
  let senderHash: string

  // Test user EOA
  const USER_SECRET_KEY = Fr.random()
  const DERIVATION_INDEX = 0
  let depositEOA: `0x${string}`

  // HTTP server
  let server: Server
  let baseUrl: string

  // Refund system
  let refundScheduler: RefundScheduler

  afterAll(async () => {
    if (restoreJwtFetch) restoreJwtFetch()
    if (refundScheduler) refundScheduler.stop()
    await new Promise<void>((resolve, reject) => {
      if (!server) return resolve()
      server.close((err) => (err ? reject(err) : resolve()))
    })
  })

  beforeAll(async () => {
    const [anvilRunning, aztecRunning] = await Promise.all([isAnvilRunning(), isAztecRunning()])

    if (!anvilRunning || !aztecRunning) {
      console.log("\n⚠️  Infrastructure not available.")
      console.log("   Start with: aztec start --local-network\n")
      return
    }

    infraAvailable = true

    console.log("\n" + "=".repeat(60))
    console.log("INITIALIZING INFRASTRUCTURE (refund test)")
    console.log("=".repeat(60))

    // ── L1 clients ───────────────────────────────────────────────────────────
    publicClient = createPublicClient({ chain: foundry, transport: http(L1_RPC_URL) })
    relayerWallet = createWalletClient({
      account: privateKeyToAccount(RELAYER_PRIVATE_KEY),
      chain: foundry,
      transport: http(L1_RPC_URL),
    })
    funderWallet = createWalletClient({
      account: privateKeyToAccount(FUNDER_PRIVATE_KEY),
      chain: foundry,
      transport: http(L1_RPC_URL),
    })

    // ── Aztec wallet ─────────────────────────────────────────────────────────
    aztecNode = createAztecNodeClient(AZTEC_NODE_URL)
    const nodeInfo = await aztecNode.getNodeInfo()
    registryAddress = nodeInfo.l1ContractAddresses.registryAddress.toString() as `0x${string}`
    console.log(`   Aztec registry: ${registryAddress}`)

    obsidionWallet = await ObsidionWalletBackend.create(aztecNode, {
      dataDirectory: `pxe-refund-test-${Date.now()}`,
    })

    const sponsoredFPCInstance = await getSponsoredFPCInstance()
    await obsidionWallet.pxe.registerContract({
      instance: sponsoredFPCInstance,
      artifact: SponsoredFPCContractArtifact,
    })
    sponsoredFeePaymentMethod = new SponsoredFeePaymentMethod(sponsoredFPCInstance.address)

    const accountsData = await getInitialTestAccountsData()
    const deployerData = accountsData[0]
    const { account } = await obsidionWallet.createAdminAccount(
      deployerData.secret,
      deployerData.salt,
      undefined,
      sponsoredFeePaymentMethod,
    )
    adminAccount = account
    console.log(`   Admin account: ${adminAccount.getAddress().toString()}`)

    // ── ContractService ──────────────────────────────────────────────────────
    const storage = new NodeContractServiceStorage(CONTRACT_SERVICE_VERSION, "sandbox")
    contractService = ContractService.getInstance(
      storage,
      aztecNode,
      obsidionWallet.pxe,
      "sandbox",
      {
        useHardcodedArtifact: true,
        useLocalArtifactForToken: true,
      },
    )

    // ── Deploy L1 contracts ──────────────────────────────────────────────────
    console.log("\n" + "=".repeat(60))
    console.log("DEPLOYING L1 CONTRACTS")
    console.log("=".repeat(60))

    const l1Deployment = await deployBridgeContracts(relayerWallet, publicClient, registryAddress)
    policyAddress = l1Deployment.bridgePolicy
    portalAddress = l1Deployment.tokenPortal
    l1TokenAddress = l1Deployment.testToken

    console.log(`   BridgePolicy: ${policyAddress}`)
    console.log(`   TokenPortal: ${portalAddress}`)
    console.log(`   TestERC20: ${l1TokenAddress}`)

    // ── Deploy L2 Bridge (token=ZERO initially) ───────────────────────────────
    console.log("\n" + "=".repeat(60))
    console.log("DEPLOYING L2 BRIDGE")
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

    bridgeService = new BridgeService(bridgeServiceConfig, obsidionWallet, adminAccount)

    const l2Bridge = await bridgeService.deployL2Bridge(
      { tokenAddress: AztecAddress.ZERO, portalAddress },
      { from: adminAccount.getAddress(), fee: { paymentMethod: sponsoredFeePaymentMethod } },
    )
    l2BridgeAddress = l2Bridge.address
    console.log(`   L2 Bridge: ${l2BridgeAddress.toString()}`)

    // ── Deploy L2 Token ───────────────────────────────────────────────────────
    console.log("\n" + "=".repeat(60))
    console.log("DEPLOYING L2 TOKEN")
    console.log("=".repeat(60))

    const tokenDeploy = await deployTestToken(
      obsidionWallet as unknown as ObsidionWalletTest,
      adminAccount.getAddress(),
      l2BridgeAddress,
      adminAccount.getAddress(),
      0n,
      undefined,
      "RefundTestToken",
      "RTT",
      18n,
      {
        from: adminAccount.getAddress(),
        fee: { paymentMethod: sponsoredFeePaymentMethod },
      },
    )
    l2TokenAddress = tokenDeploy.contract.address
    l2Token = tokenDeploy.contract
    console.log(`   L2 Token: ${l2TokenAddress.toString()}`)

    // ── Set token on bridge + initialize L1 portal ────────────────────────────
    console.log("\n" + "=".repeat(60))
    console.log("SETTING TOKEN ON BRIDGE & INITIALIZING L1 PORTAL")
    console.log("=".repeat(60))

    await bridgeService.setToken(l2TokenAddress, {
      from: adminAccount.getAddress(),
      fee: { paymentMethod: sponsoredFeePaymentMethod },
    })

    await initializePortal(
      relayerWallet,
      publicClient,
      portalAddress,
      registryAddress,
      l1TokenAddress,
      l2BridgeAddress.toString() as `0x${string}`,
    )

    bridgeService.getBridgeManager().setL2BridgeAddress(l2BridgeAddress.toString() as `0x${string}`)

    // ── JWT mocking + email registry ──────────────────────────────────────────
    const GOOGLE_CLIENT_ID = "obsidion-wallet.apps.googleusercontent.com"
    const APPLE_AUD = "signin.obsidion.xyz"
    const BACKEND_URL = "http://localhost:5010/email"
    const networkID = poseidon2Hash([BigInt(await aztecNode.getBlockNumber())])

    emailRegistryService = new EmailRegistryService(
      obsidionWallet,
      adminAccount,
      BACKEND_URL,
      [GOOGLE_CLIENT_ID, APPLE_AUD],
      networkID.toString(),
    )

    const dummyPayload = createJwtPayload("refund-test@obsidion.xyz", "0")
    const mockSetup = setupJwtMocking(dummyPayload)
    restoreJwtFetch = mockSetup.restoreFetch

    const emailRegistry = await emailRegistryService.deployEmailRegistryAndInitialize({
      sendOptions: {
        from: adminAccount.getAddress(),
        fee: { paymentMethod: sponsoredFeePaymentMethod },
      },
    })
    emailRegistryAddress = emailRegistry.address

    // ── TokenService ──────────────────────────────────────────────────────────
    tokenService = await TokenService.create(obsidionWallet, adminAccount)

    // ── Paylink setup with PAST timestamps ────────────────────────────────────
    paylinkService = new PaylinkService(
      obsidionWallet,
      adminAccount,
      tokenService,
      contractService,
      emailRegistryAddress,
    )

    const commitment = await paylinkService.computeCommitmentHash(DEFAULT_CONTRACTS.sendToEmail, {
      email: "refund-test@obsidion.xyz",
    })

    // PAST timestamps — paylink is already expired
    const now = Math.floor(Date.now() / 1000)
    paylinkArgs = {
      amount: DEPOSIT_AMOUNT,
      hash: commitment,
      token: l2TokenAddress,
      from_claimable: BigInt(now - 7200),    // 2h ago
      until_claimable: BigInt(now - 3600),   // 1h ago
      registry_address: emailRegistryAddress,
    }

    // Compute senderHash = poseidon2Hash([BigInt(funderWallet.address)])
    senderHash = poseidon2Hash([BigInt(funderWallet.account.address)]).toString()

    paylinkSecret = Fr.random()
    const artifact = await contractService.getArtifactForContract(DEFAULT_CONTRACTS.l1SendToEmail)
    paylinkInstance = await getContractInstanceFromInstantiationParams(artifact, {
      constructorArgs: [
        paylinkArgs.amount,
        paylinkArgs.hash,
        paylinkArgs.token,
        paylinkArgs.registry_address,
        paylinkArgs.from_claimable,
        paylinkArgs.until_claimable,
        new Fr(BigInt(senderHash)),
      ],
      salt: new Fr(0n),
      publicKeys: (await deriveKeys(paylinkSecret)).publicKeys,
      deployer: l2BridgeAddress,
    })
    await obsidionWallet.registerContract(paylinkInstance, artifact, paylinkSecret)
    paylinkAddress = paylinkInstance.address
    console.log(`   Paylink address: ${paylinkAddress.toString()}`)

    // ── Compute deposit EOA ───────────────────────────────────────────────────
    depositEOA = bridgeService.getDepositAddress(USER_SECRET_KEY, DERIVATION_INDEX)
    console.log(`   Deposit EOA: ${depositEOA}`)

    // ── Create L2 Refunder + RefundScheduler ──────────────────────────────────
    const l2Refunder = new L2Refunder(
      obsidionWallet,
      adminAccount,
      contractService,
      {
        tokenAddress: l2TokenAddress,
        bridgeAddress: l2BridgeAddress,
      },
      sponsoredFeePaymentMethod,
    )

    // Very long interval so no automatic ticks fire
    refundScheduler = new RefundScheduler(l2Refunder, bridgeService, {
      checkIntervalMs: 999_999_999,
    })

    // ── Start Express server on a random port ─────────────────────────────────
    console.log("\n" + "=".repeat(60))
    console.log("STARTING HTTP SERVER")
    console.log("=".repeat(60))

    const app = createApp(bridgeService, undefined, undefined, refundScheduler)
    await new Promise<void>((resolve) => {
      server = app.listen(0, () => {
        const addr = server.address() as { port: number }
        baseUrl = `http://localhost:${addr.port}`
        console.log(`   HTTP server listening at ${baseUrl}`)
        resolve()
      })
    })

    console.log("\n" + "=".repeat(60))
    console.log("INITIALIZATION COMPLETE")
    console.log("=".repeat(60) + "\n")
  }, 300_000)

  // ── Test 1: POST /setup ─────────────────────────────────────────────────────

  it("should setup deposit EOA via POST /setup", async () => {
    if (!infraAvailable) return

    console.log("\n📋 POST /setup")

    const signatures = await bridgeService.createSetupSignatures(
      USER_SECRET_KEY,
      paylinkAddress,
      DERIVATION_INDEX,
    )

    const res = await fetch(`${baseUrl}/setup`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(signatures, (_, v) => (typeof v === "bigint" ? v.toString() : v)),
    })

    expect(res.status).toBe(200)
    const data = (await res.json()) as Record<string, unknown>
    expect(data.eoaAddress).toBe(depositEOA)

    console.log(`   EOA: ${data.eoaAddress}`)
  }, 120_000)

  // ── Test 2: Fund deposit EOA ────────────────────────────────────────────────

  it("should fund deposit EOA with L1 tokens", async () => {
    if (!infraAvailable) return

    console.log("\n📋 Fund deposit EOA")

    const funderAddress = funderWallet.account.address
    await mintTestTokens(funderWallet, publicClient, l1TokenAddress, funderAddress, DEPOSIT_AMOUNT)

    const transferHash = await funderWallet.writeContract({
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
    })
    await publicClient.waitForTransactionReceipt({ hash: transferHash })

    const balance = await bridgeService.getDepositBalance(depositEOA)
    expect(balance).toBe(DEPOSIT_AMOUNT)

    console.log(`   Transferred ${DEPOSIT_AMOUNT / 10n ** 18n} tokens to deposit EOA`)
  }, 60_000)

  // ── Test 3: POST /sweep with expired timestamps ─────────────────────────────

  it("should sweep funds into expired paylink via POST /sweep", async () => {
    if (!infraAvailable) return

    console.log("\n📋 POST /sweep (expired paylink)")

    const body = {
      eoaAddress: depositEOA,
      recipient: paylinkAddress.toString(),
      derivationIndex: DERIVATION_INDEX,
      claimPrivate: true,
      commitment: paylinkArgs.hash.toString(),
      fromClaimable: paylinkArgs.from_claimable.toString(),
      untilClaimable: paylinkArgs.until_claimable.toString(),
      registryAddress: paylinkArgs.registry_address.toString(),
      paylinkSecret: paylinkSecret.toString(),
      paylinkAmount: paylinkArgs.amount.toString(),
      paylinkToken: paylinkArgs.token.toString(),
      senderHash,
      l1SenderAddress: funderWallet.account.address,
    }

    const postRes = await fetch(`${baseUrl}/sweep`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    })

    expect(postRes.status).toBe(200)
    const postData = (await postRes.json()) as { jobId: string; status: string }
    expect(postData.status).toBe("pending")

    const jobId = postData.jobId
    console.log(`   Job ID: ${jobId} — polling...`)

    const result = await pollJob(baseUrl, `sweep/${jobId}`, 300_000)
    console.log(`   Sweep result:`, result)

    expect((result.result as any).amount).toBe(DEPOSIT_AMOUNT.toString())

    // Verify L2 paylink balance
    const l2Balance = await l2Token.methods
      .balance_of_private(paylinkAddress)
      .simulate({ from: paylinkAddress })
    expect(l2Balance).toBe(DEPOSIT_AMOUNT)
    console.log(`   L2 paylink balance: ${l2Balance}`)
  }, 300_000)

  // ── Test 4: GET /paylinks ───────────────────────────────────────────────────

  it("should track paylink with status 'active'", async () => {
    if (!infraAvailable) return

    console.log("\n📋 GET /paylinks")

    const res = await fetch(`${baseUrl}/paylinks`)
    expect(res.status).toBe(200)
    const paylinks = (await res.json()) as any[]
    expect(paylinks.length).toBeGreaterThanOrEqual(1)

    const tracked = paylinks.find((p: any) => p.paylinkAddress === paylinkAddress.toString())
    expect(tracked).toBeDefined()
    expect(tracked.status).toBe("active")
    expect(tracked.l1SenderAddress).toBe(funderWallet.account.address)

    console.log(`   Found tracked paylink: ${tracked.paylinkAddress}`)
    console.log(`   Status: ${tracked.status}`)

    // The sweep handler uses module-level PORTAL_ADDRESS (from env) which is
    // undefined in tests. Patch the record so the L2Refunder can find the portal.
    if (!tracked.portalAddress || tracked.portalAddress === "undefined") {
      relayerState.updatePaylink(tracked.paylinkAddress, {
        portalAddress: portalAddress,
        l1ChainId: String(L1_CHAIN_ID),
      })
      console.log(`   Patched portalAddress and l1ChainId on paylink record`)
    }
  })

  // ── Test 5: Refund expired paylink ──────────────────────────────────────────

  it("should refund expired paylink back to L1", async () => {
    if (!infraAvailable) return

    console.log("\n📋 Refund expired paylink")

    // Record L1 funder balance before refund
    const balanceOfAbi = [
      {
        name: "balanceOf",
        type: "function",
        inputs: [{ name: "account", type: "address" }],
        outputs: [{ name: "", type: "uint256" }],
        stateMutability: "view",
      },
    ] as const

    const l1BalanceBefore = (await publicClient.readContract({
      address: l1TokenAddress,
      abi: balanceOfAbi,
      functionName: "balanceOf",
      args: [funderWallet.account.address],
    })) as bigint
    console.log(`   L1 funder balance before: ${l1BalanceBefore / 10n ** 18n} tokens`)

    // Trigger the refund scheduler manually
    console.log("   Triggering refund scheduler tick...")
    await (refundScheduler as any).tick()
    console.log("   Tick complete")

    // Verify paylink status is "refunded"
    const res = await fetch(`${baseUrl}/paylinks/${paylinkAddress.toString()}`)
    expect(res.status).toBe(200)
    const record = (await res.json()) as any
    expect(record.status).toBe("refunded")
    console.log(`   Paylink status: ${record.status}`)

    // Verify L2 paylink balance is 0
    const l2Balance = await l2Token.methods
      .balance_of_private(paylinkAddress)
      .simulate({ from: paylinkAddress })
    expect(l2Balance).toBe(0n)
    console.log(`   L2 paylink balance: ${l2Balance}`)

    // Verify L1 funder balance increased by DEPOSIT_AMOUNT
    const l1BalanceAfter = (await publicClient.readContract({
      address: l1TokenAddress,
      abi: balanceOfAbi,
      functionName: "balanceOf",
      args: [funderWallet.account.address],
    })) as bigint
    expect(l1BalanceAfter).toBe(l1BalanceBefore + DEPOSIT_AMOUNT)
    console.log(
      `   L1 funder balance after: ${l1BalanceAfter / 10n ** 18n} tokens (+${DEPOSIT_AMOUNT / 10n ** 18n})`,
    )
  }, 300_000)
})
