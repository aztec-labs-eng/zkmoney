/**
 * E2E Test: CREATE2 Stealth ENS Flow
 *
 * Exercises the full ENS stealth deposit flow end-to-end:
 *
 *   Alice registers `alice.zk.money` → Bob resolves it via CCIP-Read →
 *   gets stealth CREATE2 deposit address → funds it → relayer sweeps +
 *   claims on L2 → Alice's L2 account receives the tokens.
 *
 * Prerequisites:
 *   aztec start --local-network
 */

import { describe, it, expect, beforeAll, afterAll } from "vitest"
import type { Server } from "http"
import {
  createPublicClient,
  createWalletClient,
  http,
  decodeAbiParameters,
  getAddress,
  type Address,
} from "viem"
import { privateKeyToAccount } from "viem/accounts"
import { foundry } from "viem/chains"
import { Fr } from "@aztec/aztec.js/fields"
import { AztecAddress, EthAddress } from "@aztec/aztec.js/addresses"
import { createAztecNodeClient } from "@aztec/aztec.js/node"
import { SponsoredFeePaymentMethod } from "@aztec/aztec.js/fee"
import type { AztecNode } from "@aztec/aztec.js/node"
import type { BaseAccount } from "@aztec/aztec.js/account"
import { getInitialTestAccountsData } from "@aztec/accounts/testing"
import { SponsoredFPCContractArtifact } from "@aztec/noir-contracts.js/SponsoredFPC"

import { deployTestToken } from "../../../sdk/test/utils/helper.js"

import {
  deployBridgeContracts,
  initializePortal,
  mintTestTokens,
  loadArtifact,
  deriveStealthKeys,
  deriveRefundBaseKeys,
  extractViewingKeyNode,
  computeSalt,
  computeDepositAddress,
  loadStealthDepositBytecode,
  ObsidionStealthResolverAbi,
} from "@obsidion/l1-bridge"
import {
  getSponsoredFPCInstance,
  ContractService,
  NodeContractServiceStorage,
  CONTRACT_SERVICE_VERSION,
  TokenContract,
  Network,
  deriveXmtpSigner,
  TokenBridgeService,
  TokenService,
} from "@obsidion/sdk"

import { ObsidionWalletBackend } from "@obsidion/sdk/backend"
import {
  AZTEC_NODE_URL as CORE_AZTEC_NODE_URL,
  L1_CHAIN_ID as CORE_L1_CHAIN_ID,
  L1_RPC_URL as CORE_L1_RPC_URL,
} from "@obsidion/core/constants"
import { BridgeService, type BridgeServiceConfig } from "../src/BridgeService.js"
import { createApp } from "../app.js"
import { RelayerState } from "../src/RelayerState.js"
import { JobQueue } from "../src/JobQueue.js"
import { createApp as createGatewayApp } from "../../ens-gateway/app.js"
import type { GatewayConfig } from "../../ens-gateway/src/utils/config.js"
import type { ObsidionWalletTest } from "@obsidion/sdk/test"
import { buildCcipCallData, dnsEncodeName } from "../../ens-gateway/src/utils/dnsName.js"
import type { StealthAddressRecord } from "../../ens-gateway/src/stores/IStealthAddressStore.js"

// -- Constants ---------------------------------------------------------------

const RELAYER_PRIVATE_KEY =
  "0xac0974bec39a17e36ba4a6b4d238ff944bacb478cbed5efcae784d7bf4f2ff80" as const
const FUNDER_PRIVATE_KEY =
  "0x59c6995e998f97a5a0044966f0945389dc9e86dae88c7a8412f4603b6b78690d" as const
// Anvil account #2 — used as the CCIP-Read gateway signer
const GATEWAY_SIGNER_PRIVATE_KEY =
  "0x5de4111afa1a4b94908f83103eb1f1706367c2e68ca870fc3fb9a804cdab365a" as const

const L1_RPC_URL = CORE_L1_RPC_URL.LOCAL
const AZTEC_NODE_URL = CORE_AZTEC_NODE_URL
const L1_CHAIN_ID = BigInt(CORE_L1_CHAIN_ID.LOCAL)
const SWEEP_CONCURRENCY = 10
const WITHDRAW_CONCURRENCY = 10

const DEPOSIT_AMOUNT = 100n * 10n ** 6n

const ERC20_BALANCE_OF_ABI = [
  {
    name: "balanceOf",
    type: "function",
    inputs: [{ name: "account", type: "address" }],
    outputs: [{ name: "", type: "uint256" }],
    stateMutability: "view",
  },
] as const

// -- Helpers -----------------------------------------------------------------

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

// -- Test suite --------------------------------------------------------------

describe("E2E: CREATE2 stealth ENS flow", () => {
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
  let contractService: ContractService

  // L1 addresses
  let portalAddress: Address
  let l1TokenAddress: Address
  let registryAddress: Address
  let factoryAddress: Address
  let resolverAddress: Address

  // L2 addresses / contracts
  let l2TokenAddress: AztecAddress
  let l2BridgeAddress: AztecAddress
  let l2Token: TokenContract

  // Services
  let bridgeService: BridgeService

  // Alice stealth identity
  const aliceSecret = Fr.random()
  let aliceStealthKeys: ReturnType<typeof deriveStealthKeys>
  let aliceViewingKeyNodeXpriv: string
  let aliceAccount: BaseAccount
  let aliceL2Address: AztecAddress

  // HTTP servers
  let relayerServer: Server
  let relayerBaseUrl: string
  let gatewayServer: Server
  let gatewayBaseUrl: string
  let sweepPoller: ReturnType<typeof createGatewayApp>["sweepPoller"]
  let stealthStore: ReturnType<typeof createGatewayApp>["stealthStore"]
  let relayerStore: RelayerState

  // Deposit address resolved via CCIP-Read
  let depositAddress: Address
  let stealthRecord: StealthAddressRecord | null

  afterAll(async () => {
    if (sweepPoller) sweepPoller.stop()
    await new Promise<void>((resolve, reject) => {
      if (!gatewayServer) return resolve()
      gatewayServer.close((err: unknown) => (err ? reject(err) : resolve()))
    })
    await new Promise<void>((resolve, reject) => {
      if (!relayerServer) return resolve()
      relayerServer.close((err: unknown) => (err ? reject(err) : resolve()))
    })
    // Store cleanup handled by gateway teardown
  })

  beforeAll(async () => {
    const [anvilRunning, aztecRunning] = await Promise.all([isAnvilRunning(), isAztecRunning()])

    if (!anvilRunning || !aztecRunning) {
      console.log("\n  Infrastructure not available.")
      console.log("   Start with: aztec start --local-network\n")
      return
    }

    infraAvailable = true

    console.log("\n" + "=".repeat(60))
    console.log("INITIALIZING CREATE2 STEALTH ENS FLOW TEST")
    console.log("=".repeat(60))

    // Clear stores from previous runs — handled by gateway initialization

    // -- L1 clients -----------------------------------------------------------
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

    // -- Aztec wallet ---------------------------------------------------------
    aztecNode = createAztecNodeClient(AZTEC_NODE_URL)
    const nodeInfo = await aztecNode.getNodeInfo()
    registryAddress = nodeInfo.l1ContractAddresses.registryAddress.toString() as `0x${string}`
    const rollupId = nodeInfo.l1ContractAddresses.rollupAddress.toString()
    console.log(`   Aztec registry: ${registryAddress}`)
    console.log(`   Rollup ID: ${rollupId}`)

    obsidionWallet = await ObsidionWalletBackend.create(aztecNode, {
      dataDirectory: `pxe-create2-test-${Date.now()}`,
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
    adminAccount = account as BaseAccount
    console.log(`   Admin account: ${adminAccount.getAddress().toString()}`)

    // -- ContractService ------------------------------------------------------
    const storage = new NodeContractServiceStorage(CONTRACT_SERVICE_VERSION, Network.SANDBOX)
    contractService = ContractService.getInstance(
      storage,
      aztecNode,
      obsidionWallet.pxe,
      Network.SANDBOX,
      {
        useHardcodedArtifact: true,
        useLocalArtifactForToken: true,
      },
    )

    // -- Deploy L1 contracts --------------------------------------------------
    console.log("\n" + "=".repeat(60))
    console.log("DEPLOYING L1 CONTRACTS")
    console.log("=".repeat(60))

    const l1Deployment = await deployBridgeContracts(relayerWallet, publicClient, registryAddress)
    portalAddress = l1Deployment.tokenPortal
    l1TokenAddress = l1Deployment.testToken
    factoryAddress = l1Deployment.stealthDepositFactory!
    console.log(`   TokenPortal: ${portalAddress}`)
    console.log(`   TestERC20: ${l1TokenAddress}`)
    console.log(`   StealthDepositFactory: ${factoryAddress}`)

    // -- Deploy L2 Bridge (token=ZERO initially) ------------------------------
    console.log("\n" + "=".repeat(60))
    console.log("DEPLOYING L2 BRIDGE")
    console.log("=".repeat(60))

    const l2BridgePlaceholder = AztecAddress.ZERO
    const bridgeServiceConfig: BridgeServiceConfig = {
      l1Config: {
        l1RpcUrl: L1_RPC_URL,
        chainId: L1_CHAIN_ID,
        portalAddress,
        tokenAddress: l1TokenAddress,
        l2BridgeAddress: l2BridgePlaceholder,
        factoryAddress,
      },
      relayerPrivateKey: RELAYER_PRIVATE_KEY,
      l1Chain: foundry,
      l1ChainId: L1_CHAIN_ID,
      l2TimeoutSeconds: 300,
      network: Network.SANDBOX,
    }

    bridgeService = new BridgeService(bridgeServiceConfig, obsidionWallet, adminAccount)

    const l2Bridge = await bridgeService.deployL2Bridge(
      { tokenAddress: AztecAddress.ZERO, portalAddress },
      { from: adminAccount.getAddress(), fee: { paymentMethod: sponsoredFeePaymentMethod } },
    )
    l2BridgeAddress = l2Bridge.address
    console.log(`   L2 Bridge: ${l2BridgeAddress.toString()}`)

    // -- Deploy L2 Token ------------------------------------------------------
    console.log("\n" + "=".repeat(60))
    console.log("DEPLOYING L2 TOKEN")
    console.log("=".repeat(60))

    const tokenDeploy = await deployTestToken(
      //@ts-ignore
      obsidionWallet as unknown as ObsidionWalletTest,
      adminAccount.getAddress(),
      l2BridgeAddress,
      adminAccount.getAddress(),
      0n,
      undefined,
      "BridgeTestToken",
      "BTT",
      6n,
      {
        from: adminAccount.getAddress(),
        fee: { paymentMethod: sponsoredFeePaymentMethod },
      },
    )
    l2TokenAddress = tokenDeploy.contract.address
    l2Token = tokenDeploy.contract
    console.log(`   L2 Token: ${l2TokenAddress.toString()}`)

    // -- Set token on bridge + initialize L1 portal ---------------------------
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
      l2BridgeAddress,
    )

    // -- Alice's stealth identity ---------------------------------------------
    console.log("\n" + "=".repeat(60))
    console.log("SETTING UP ALICE'S STEALTH IDENTITY")
    console.log("=".repeat(60))

    aliceStealthKeys = deriveStealthKeys(aliceSecret.toBigInt())
    const aliceRefundKeys = deriveRefundBaseKeys(aliceSecret.toBigInt())
    const aliceXmtpAddress = deriveXmtpSigner(aliceSecret.toBigInt()).address
    const viewingKeyNode = extractViewingKeyNode(aliceStealthKeys.viewingPrivateKey)
    aliceViewingKeyNodeXpriv = viewingKeyNode.privateExtendedKey

    const aliceDeployment = await obsidionWallet.createAdminAccount(
      aliceSecret,
      undefined,
      undefined,
      sponsoredFeePaymentMethod,
    )
    aliceAccount = aliceDeployment.account as BaseAccount
    aliceL2Address = aliceAccount.getAddress()

    console.log(`   Alice spending pub: ${aliceStealthKeys.spendingPublicKey}`)
    console.log(`   Alice L2 address: ${aliceL2Address.toString()}`)

    // -- Deploy ObsidionStealthResolver on L1 ---------------------------------
    console.log("\n" + "=".repeat(60))
    console.log("DEPLOYING STEALTH RESOLVER")
    console.log("=".repeat(60))

    // Start gateway on random port first to know the URL for the resolver
    const tempServer = await new Promise<Server>((resolve) => {
      const { createServer } = require("http")
      const s = createServer()
      s.listen(0, () => resolve(s))
    })
    const gatewayPort = (tempServer.address() as { port: number }).port
    tempServer.close()

    const signerAccount = privateKeyToAccount(GATEWAY_SIGNER_PRIVATE_KEY)
    const resolverArtifact = loadArtifact("ObsidionStealthResolver")

    const resolverHash = await relayerWallet.deployContract({
      abi: resolverArtifact.abi,
      bytecode: resolverArtifact.bytecode,
      args: [signerAccount.address, [`http://localhost:${gatewayPort}/ccip/{sender}/{data}`], 300n],
    })
    const resolverReceipt = await publicClient.waitForTransactionReceipt({ hash: resolverHash })
    resolverAddress = resolverReceipt.contractAddress!
    console.log(`   Resolver: ${resolverAddress}`)
    console.log(`   Signer: ${signerAccount.address}`)

    // -- Start ENS gateway ----------------------------------------------------
    console.log("\n" + "=".repeat(60))
    console.log("STARTING ENS GATEWAY")
    console.log("=".repeat(60))

    const gatewayConfig: GatewayConfig = {
      signerPrivateKey: GATEWAY_SIGNER_PRIVATE_KEY,
      l1RpcUrl: L1_RPC_URL,
      l1ChainId: L1_CHAIN_ID,
      rollupId,
      factoryAddress,
      portalAddress,
      tokenAddress: l1TokenAddress,
      relayerUrl: "http://localhost:0", // will be set after relayer starts
      port: gatewayPort,
      responseTtl: 300,
      sweepPollInterval: 999_999_999, // disabled — we trigger manually
      sweepStaleAfterMs: 999_999_999, // disabled in tests
      sweepReconcileInterval: 999_999_999, // disabled in tests
      resolverAddress,
      APP_ATTEST_ENABLED: false,
      SWEEP_POLLER_ENABLED: true,
      IS_TEST_MODE: true,
      TAG_RESOLVER_ONLY: false,
    }

    const gatewayResult = createGatewayApp(gatewayConfig)
    sweepPoller = gatewayResult.sweepPoller
    stealthStore = gatewayResult.stealthStore

    await new Promise<void>((resolve) => {
      gatewayServer = gatewayResult.app.listen(gatewayPort, () => {
        gatewayBaseUrl = `http://localhost:${gatewayPort}`
        console.log(`   ENS gateway listening at ${gatewayBaseUrl}`)
        resolve()
      })
    })

    // -- Start bridge relayer -------------------------------------------------
    console.log("\n" + "=".repeat(60))
    console.log("STARTING BRIDGE RELAYER")
    console.log("=".repeat(60))

    relayerStore = new RelayerState()
    const sweepQueue = new JobQueue(SWEEP_CONCURRENCY, relayerStore)
    const withdrawQueue = new JobQueue(WITHDRAW_CONCURRENCY, relayerStore)
    const relayerApp = createApp(
      bridgeService,
      relayerStore,
      sweepQueue,
      withdrawQueue,
      sponsoredFeePaymentMethod,
    )
    await new Promise<void>((resolve) => {
      relayerServer = relayerApp.listen(0, () => {
        const addr = relayerServer.address() as { port: number }
        relayerBaseUrl = `http://localhost:${addr.port}`
        console.log(`   Bridge relayer listening at ${relayerBaseUrl}`)
        resolve()
      })
    })

    // -- Register Alice via POST /register-tag --------------------------------
    console.log("\n" + "=".repeat(60))
    console.log("REGISTERING ALICE")
    console.log("=".repeat(60))

    // In IS_TEST_MODE, Schnorr signature verification is skipped — use a dummy.
    // taggingPublicKey is derived from Alice's secret via the tag auth domain
    // separator, but in test mode any valid-looking hex string works.
    const dummyTaggingPublicKey = "0x" + "aa".repeat(33)
    const dummySignature = "0x" + "00".repeat(64)
    const dummyStealthSignature = "0x" + "00".repeat(65)

    const regRes = await fetch(`${gatewayBaseUrl}/register-tag`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        tag: "alice",
        l2Address: aliceL2Address.toString(),
        taggingPublicKey: dummyTaggingPublicKey,
        rollupId,
        signature: dummySignature,
        xmtpAddress: aliceXmtpAddress,
        spendingPublicKey: aliceStealthKeys.spendingPublicKey,
        viewingKeyNodeXpriv: aliceViewingKeyNodeXpriv,
        refundBasePublicKey: aliceRefundKeys.refundBasePublicKey,
        stealthSignature: dummyStealthSignature,
      }),
    })
    const regData = await regRes.json()
    console.log(`   Registration: ${regRes.status}`, regData)
    expect(regRes.status).toBeLessThan(300)

    console.log("\n" + "=".repeat(60))
    console.log("INITIALIZATION COMPLETE")
    console.log("=".repeat(60) + "\n")
  }, 420_000)

  // -- Test 1: CCIP-Read resolve → deposit address ----------------------------

  it("should resolve alice.zk.money via CCIP-Read and return correct deposit address", async () => {
    if (!infraAvailable) return

    console.log("\n CCIP-Read resolve")

    // Step a: Build DNS-encoded name and callData
    const callData = buildCcipCallData("alice")

    // Step b: Call resolver's resolve() — should revert with OffchainLookup.
    // Viem wraps the revert as a ContractFunctionExecutionError with an
    // OffchainLookupError cause. We just need to verify the revert happened.
    try {
      await publicClient.readContract({
        address: resolverAddress,
        abi: ObsidionStealthResolverAbi,
        functionName: "resolve",
        args: [dnsEncodeName("alice.zk.money"), "0x3b3b57de" + "00".repeat(32)],
      })
      // If we get here, the contract didn't revert — fail the test
      expect.fail("Expected OffchainLookup revert but call succeeded")
    } catch (err: any) {
      const isOffchainLookup =
        err.cause?.name === "OffchainLookupError" ||
        err.walk?.()?.data?.errorName === "OffchainLookup" ||
        String(err.message ?? "").includes("OffchainLookup") ||
        String(err.message ?? "").includes("HTTP request failed")
      expect(isOffchainLookup).toBe(true)
      console.log("   OffchainLookup revert received")
    }

    // Step c: Call the gateway GET /ccip/{resolverAddress}/{callData}
    const gatewayUrl = `${gatewayBaseUrl}/ccip/${resolverAddress}/${callData}`
    console.log(`   Gateway URL: ${gatewayUrl.slice(0, 120)}...`)
    const gatewayRes = await fetch(gatewayUrl)
    if (gatewayRes.status !== 200) {
      const body = await gatewayRes.text()
      console.log(`   Gateway error (${gatewayRes.status}): ${body.slice(0, 500)}`)
    }
    expect(gatewayRes.status).toBe(200)
    const gatewayData = (await gatewayRes.json()) as { data: `0x${string}` }
    console.log(`   Gateway response received`)

    // Step d: Call resolver's resolveWithProof
    const resolvedResult = await publicClient.readContract({
      address: resolverAddress,
      abi: ObsidionStealthResolverAbi,
      functionName: "resolveWithProof",
      args: [gatewayData.data, callData],
    })
    console.log(`   resolveWithProof succeeded`)

    // Step e: Decode the result to get the deposit address
    const [resolvedAddress] = decodeAbiParameters(
      [{ type: "address" }],
      resolvedResult as `0x${string}`,
    )
    depositAddress = getAddress(resolvedAddress as string) as `0x${string}`
    console.log(`   Deposit address: ${depositAddress}`)

    // Step f: Verify it matches our local computeDepositAddress
    const pending = await stealthStore.getPendingAddresses()
    expect(pending.length).toBeGreaterThan(0)
    stealthRecord = await stealthStore.getAddress(depositAddress)
    expect(stealthRecord).not.toBeNull()

    const bytecode = loadStealthDepositBytecode()
    const salt = computeSalt(
      stealthRecord!.recipientHash,
      stealthRecord!.refundAddress,
      l1TokenAddress,
    )
    const expectedAddress = computeDepositAddress(
      factoryAddress,
      salt,
      stealthRecord!.recipientHash,
      stealthRecord!.refundAddress,
      l1TokenAddress,
      portalAddress,
      bytecode,
    )

    expect(getAddress(depositAddress)).toBe(getAddress(expectedAddress))
    console.log(`   Address verified against local computation`)
  }, 120_000)

  // -- Test 2: Fund → sweep → verify L2 balance ------------------------------

  it("should fund deposit address, sweep via relayer, and verify L2 balance", async () => {
    if (!infraAvailable) return
    expect(depositAddress).toBeDefined()
    expect(stealthRecord).not.toBeNull()

    console.log("\n Fund → sweep → verify L2 balance")

    // Step a: Mint tokens to funder, transfer to deposit address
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
      args: [depositAddress, DEPOSIT_AMOUNT],
    })
    await publicClient.waitForTransactionReceipt({ hash: transferHash })
    console.log(`   Transferred ${DEPOSIT_AMOUNT / 10n ** 6n} tokens to deposit address`)

    // Step b: Register bridge contracts on PXE
    await bridgeService.registerBridgeContracts()

    // Step c: POST /sweep to the relayer
    // sharedSecret comes from Postgres as a decimal string — convert to 0x-prefixed 32-byte hex
    const sharedSecretBigInt = BigInt(stealthRecord!.sharedSecret)
    const sharedSecretHex = ("0x" +
      sharedSecretBigInt.toString(16).padStart(64, "0")) as `0x${string}`
    const sweepBody = {
      salt: stealthRecord!.salt,
      recipientHash: stealthRecord!.recipientHash,
      refundAddress: stealthRecord!.refundAddress,
      recipient: stealthRecord!.recipient,
      stealthTag: stealthRecord!.stealthTag,
      sharedSecret: sharedSecretHex,
      nonce: stealthRecord!.nonce,
    }
    console.log(`   Sweep body: salt=${sweepBody.salt.slice(0, 10)}... nonce=${sweepBody.nonce}`)

    // TODO: we have the sweeper polling for resolved addresses, in this case we should not have to call the resolver.

    const postRes = await fetch(`${relayerBaseUrl}/sweep`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(sweepBody),
    })

    if (postRes.status !== 200) {
      const errBody = await postRes.text()
      console.log(`   Sweep POST error (${postRes.status}): ${errBody}`)
    }
    expect(postRes.status).toBe(200)
    const postData = (await postRes.json()) as { jobId: string; status: string }
    expect(postData.status).toBe("pending")
    expect(typeof postData.jobId).toBe("string")

    const jobId = postData.jobId
    console.log(`   Sweep job ID: ${jobId} -- polling...`)

    // Step d: Poll /sweep/{jobId} until done
    const result = await pollJob(relayerBaseUrl, `sweep/${jobId}`, 300_000)
    console.log(`   Sweep result:`, result)
    expect((result.result as any).amount).toBe(DEPOSIT_AMOUNT.toString())

    // Step e: Verify Alice's L2 balance_of_private = DEPOSIT_AMOUNT
    const aliceBalance = await l2Token.methods
      .balance_of_private(aliceL2Address)
      .simulate({ from: aliceL2Address })
    expect(aliceBalance.result).toBe(DEPOSIT_AMOUNT)
    console.log(`   Alice L2 private balance: ${aliceBalance}`)

    // Step f: Verify the L1 deposit address has 0 balance
    const l1Balance = await bridgeService.getSweepManager().getDepositBalance(depositAddress)
    expect(l1Balance).toBe(0n)
    console.log(`   L1 deposit address balance: 0 (verified)`)
  }, 300_000)

  it("should exit Alice's private L2 balance and withdraw it back to L1", async () => {
    if (!infraAvailable) return

    console.log("\n Withdraw back into L1")

    const withdrawAmount = DEPOSIT_AMOUNT
    const l1Recipient = getAddress(privateKeyToAccount(GATEWAY_SIGNER_PRIVATE_KEY).address)

    const tokenService = await TokenService.create(
      obsidionWallet,
      aliceAccount,
      "USDC",
      l2TokenAddress,
    )
    const tokenBridgeService = await TokenBridgeService.create(
      obsidionWallet,
      aliceAccount,
      tokenService,
    )

    const l2BalanceBefore = await tokenService.getBalance(aliceAccount)
    expect(l2BalanceBefore).toBeGreaterThanOrEqual(withdrawAmount)

    const l1BalanceBefore = (await publicClient.readContract({
      address: l1TokenAddress,
      abi: ERC20_BALANCE_OF_ABI,
      functionName: "balanceOf",
      args: [l1Recipient],
    })) as bigint

    const exitResult = await tokenBridgeService.exitToL1Private(
      EthAddress.fromString(l1Recipient),
      withdrawAmount.toString(),
      {
        userAccount: aliceAccount,
        useRawAmount: true,
        sendOptions: {
          from: aliceAccount.getAddress(),
          fee: { paymentMethod: sponsoredFeePaymentMethod },
        },
      },
    )
    const exitReceipt = await exitResult.txPromise

    expect(exitReceipt.blockNumber).toBeGreaterThan(0)
    expect(exitReceipt.txHash).toMatch(/^0x[0-9a-fA-F]+$/)
    console.log(`   L2 exit tx: ${exitReceipt.txHash} at block ${exitReceipt.blockNumber}`)

    const postRes = await fetch(`${relayerBaseUrl}/withdraw`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        blockNumber: exitReceipt.blockNumber,
        amount: withdrawAmount.toString(),
        recipient: l1Recipient,
        l2TxHash: exitReceipt.txHash,
      }),
    })

    if (postRes.status !== 200) {
      const errBody = await postRes.text()
      console.log(`   Withdraw POST error (${postRes.status}): ${errBody}`)
    }
    expect(postRes.status).toBe(200)
    const postData = (await postRes.json()) as { jobId: string; status: string }
    expect(postData.status).toBe("pending")
    expect(typeof postData.jobId).toBe("string")

    console.log(`   Withdraw job ID: ${postData.jobId} -- polling...`)
    const result = await pollJob(relayerBaseUrl, `withdraw/${postData.jobId}`, 600_000)
    console.log(`   Withdraw result:`, result)

    const withdrawResult = result.result as { amount: string; recipient: Address; txHash?: string }
    expect(withdrawResult.amount).toBe(withdrawAmount.toString())
    expect(getAddress(withdrawResult.recipient)).toBe(l1Recipient)
    expect(withdrawResult.txHash).toMatch(/^0x[0-9a-fA-F]+$/)

    const l2BalanceAfter = await tokenService.getBalance(aliceAccount)
    expect(l2BalanceBefore - l2BalanceAfter).toBe(withdrawAmount)

    const l1BalanceAfter = (await publicClient.readContract({
      address: l1TokenAddress,
      abi: ERC20_BALANCE_OF_ABI,
      functionName: "balanceOf",
      args: [l1Recipient],
    })) as bigint
    expect(l1BalanceAfter - l1BalanceBefore).toBe(withdrawAmount)
    console.log(`   L1 recipient balance increased by ${withdrawAmount}`)
  }, 900_000)
})
