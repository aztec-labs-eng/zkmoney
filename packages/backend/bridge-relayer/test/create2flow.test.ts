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

import { describe, it, expect, beforeAll, afterAll, vi } from "vitest"
import type { Server } from "http"
import {
  createPublicClient,
  createWalletClient,
  http,
  decodeAbiParameters,
  getAddress,
  type Address,
} from "viem"
import { privateKeyToAccount, generatePrivateKey } from "viem/accounts"
import { foundry } from "viem/chains"
import { AztecAddress } from "@aztec/aztec.js/addresses"
import { createAztecNodeClient } from "@aztec/aztec.js/node"
import { SponsoredFeePaymentMethod } from "@aztec/aztec.js/fee"
import type { AztecNode } from "@aztec/aztec.js/node"
import type { BaseAccount, Account } from "@aztec/aztec.js/account"
import { getInitialTestAccountsData, type InitialAccountData } from "@aztec/accounts/testing"
import { SponsoredFPCContractArtifact } from "@aztec/noir-contracts.js/SponsoredFPC"
import { EthAddress } from "@aztec/aztec.js/addresses"

import {
  deployBridgeContractsWithRealNitro,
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
import { LocalTEESignerClient, registerTeeSigner } from "../src/tee/index.js"
import { EthAddress as TeeEthAddress } from "@aztec/foundation/eth-address"
import {
  getSponsoredFPCInstance,
  ContractService,
  NodeContractServiceStorage,
  CONTRACT_SERVICE_VERSION,
  AssertedTokenContract,
  DEFAULT_CONTRACTS,
  Network,
  TokenService,
  deriveXmtpSigner,
} from "@obsidion/sdk"
import { createExtendedL1Client } from "@aztec/ethereum/client"
import { buildSpendMetadata } from "@oxide/oxide-client/spend_metadata.js"
import type {
  NullificationEffectData,
  SpendMetadataResolver,
} from "@oxide/oxide-client/token_operations_collector.js"

import { ObsidionWalletBackend } from "@obsidion/sdk/backend"
import {
  AZTEC_NODE_URL as CORE_AZTEC_NODE_URL,
  L1_CHAIN_ID as CORE_L1_CHAIN_ID,
  L1_RPC_URL as CORE_L1_RPC_URL,
} from "@obsidion/core/constants"
import { BridgeService, type BridgeServiceConfig } from "../src/BridgeService.js"
import { L1Withdrawer, type L1WithdrawerConfig } from "../src/L1Withdrawer.js"
import { createApp } from "../app.js"
import { RelayerState } from "../src/RelayerState.js"
import { JobQueue } from "../src/JobQueue.js"
import { createApp as createGatewayApp } from "../../ens-gateway/app.js"
import type { GatewayConfig } from "../../ens-gateway/src/utils/config.js"
import { buildCcipCallData, dnsEncodeName } from "../../ens-gateway/src/utils/dnsName.js"
import type { StealthAddressRecord } from "../../ens-gateway/src/stores/IStealthAddressStore.js"

/**
 * Build a SpendMetadataResolver for a Schnorr-backed `InitialAccountData`
 * fixture by delegating to oxide-client's `buildSpendMetadata`. Used by the
 * user-driven E2E (test 3) — the production resolver for
 * `ObsidionAccountContract` is
 * `ObsidionAccountContractManager.makeSpendMetadataResolver()` and is
 * covered separately.
 */
function makeSchnorrFixtureResolver(account: InitialAccountData): SpendMetadataResolver {
  return async (nullified: NullificationEffectData) =>
    buildSpendMetadata({
      secret: account.secret,
      salt: account.salt,
      signingKey: account.signingKey,
      creationTxHash: nullified.creationTxHash,
    })
}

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

const DEPOSIT_AMOUNT = 100n * 10n ** 6n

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

describe("BridgeService fail-closed (relayer-side L2 claim retired)", () => {
  it("processDeposit throws before submitSweep, so no L1 funds are swept", async () => {
    const submitSweep = vi.fn()
    const getSweepManager = vi.fn(() => ({ submitSweep }))
    const svc = Object.create(BridgeService.prototype) as BridgeService
    ;(svc as { getSweepManager: unknown }).getSweepManager = getSweepManager

    // Args are unread — the guard throws before any of them (or `this`) is touched.
    await expect(
      svc.processDeposit("0x", "0x", "0x", AztecAddress.ZERO, {} as never),
    ).rejects.toThrow(/relayer-side L2 claim retired/)

    expect(getSweepManager).not.toHaveBeenCalled()
    expect(submitSweep).not.toHaveBeenCalled()
  })
})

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
  // The consolidated bridge IS the token. We keep a single bridge handle
  // and use it for both claim-target and balance_of_private.
  let l2BridgeAddress: AztecAddress
  let l2Bridge: AssertedTokenContract

  // Services
  let bridgeService: BridgeService

  // Test 3 user-driven E2E — shared TEE signer instance so the relayer's
  // BridgeService and the user-driven SDK services validate against the same
  // approved key on L2.
  let teeSignerForSdk: LocalTEESignerClient

  // Alice — real Schnorr signing account, needed so she can drive the L2
  // transfer in test 3. Sourced from `initialFundedAccounts[1]` so the
  // deployed address matches `aliceData.address` and oxide's
  // `buildSpendMetadata` (Schnorr-hardcoded) produces the right preimage.
  let aliceData: InitialAccountData
  let aliceSigningAccount: BaseAccount
  let aliceStealthKeys: ReturnType<typeof deriveStealthKeys>
  let aliceViewingKeyNodeXpriv: string
  let aliceL2Address: AztecAddress

  // Bob — second Schnorr signing account, recipient of Alice's transfer +
  // sender of the L2→L1 withdraw.
  let bobData: InitialAccountData
  let bobSigningAccount: BaseAccount
  let bobL2Address: AztecAddress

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
    const l1Addrs = nodeInfo.l1ContractAddresses
    registryAddress = l1Addrs.registryAddress.toString() as `0x${string}`
    const rollupId = l1Addrs.rollupAddress.toString()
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

    // Generate an ephemeral TEE signer for this test run. The Grumpkin pubkey
    // gets baked into the Nitro fixture below, then mirrored to L2 via
    // `registerTeeSigner` after portals are deployed. Same instance is reused
    // by the SDK-side services in test 3 so the same approved key validates
    // both the relayer claim and the user-driven transfer/withdraw.
    const draftPortalContext = {
      l1Portal: TeeEthAddress.ZERO,
      l1ChainId: L1_CHAIN_ID,
      l2Portal: AztecAddress.ZERO,
      rollupVersion: BigInt(nodeInfo.rollupVersion),
    }
    const teeSigner = await LocalTEESignerClient.ephemeral(draftPortalContext)

    // Fixture timestamp must use L1 block time, not wall clock — the rollup
    // setup may warp L1 forward, so a wall-clock timestamp would trip
    // StaleTEEAttestation in TEERegistrationLib.
    const l1Block = await publicClient.getBlock()

    const l1Deployment = await deployBridgeContractsWithRealNitro(
      relayerWallet,
      publicClient,
      {
        registry: registryAddress,
        rollup: l1Addrs.rollupAddress.toString() as `0x${string}`,
        inbox: l1Addrs.inboxAddress.toString() as `0x${string}`,
        outbox: l1Addrs.outboxAddress.toString() as `0x${string}`,
        rollupVersion: BigInt(nodeInfo.rollupVersion),
      },
      {
        pubKeyX: teeSigner.publicKey.x,
        pubKeyY: teeSigner.publicKey.y,
        ethAddress: teeSigner.ethAddress,
        encryptionPublicKey: teeSigner.encryptionPublicKey,
      },
      {
        relayerPrivateKey: RELAYER_PRIVATE_KEY,
        l1Chain: foundry,
        l1RpcUrl: L1_RPC_URL,
        l1ChainTimestampMillis: Number(l1Block.timestamp) * 1000,
      },
    )
    portalAddress = l1Deployment.tokenPortal
    l1TokenAddress = l1Deployment.testToken
    factoryAddress = l1Deployment.stealthDepositFactory!
    console.log(`   TokenPortal: ${portalAddress}`)
    console.log(`   TestERC20: ${l1TokenAddress}`)
    console.log(`   StealthDepositFactory: ${factoryAddress}`)
    console.log(`   TEE eth: ${teeSigner.ethAddress.toString()}`)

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

    bridgeService = new BridgeService(bridgeServiceConfig, obsidionWallet, adminAccount, teeSigner)

    l2Bridge = (await bridgeService.deployL2Bridge(
      {
        portalAddress,
        name: "USDC",
        symbol: "USDC",
        decimals: 6,
        minterAddress: adminAccount.getAddress(),
        adminAddress: adminAccount.getAddress(),
      },
      { from: adminAccount.getAddress(), fee: { paymentMethod: sponsoredFeePaymentMethod } },
    )) as AssertedTokenContract
    l2BridgeAddress = l2Bridge.address
    console.log(`   L2 Bridge: ${l2BridgeAddress.toString()}`)

    // -- Initialize L2 claimer + L1 portal -----------------------------------
    // Balances live on the consolidated bridge — there is no separate L2
    // token contract and no `setToken` on-chain call. Just point the claimer
    // at the bridge for `balance_of_private` lookups.
    console.log("\n" + "=".repeat(60))
    console.log("INITIALIZING L2 CLAIMER & L1 PORTAL")
    console.log("=".repeat(60))

    // Reify the signer with the real bridge context now that the L2 bridge
    // address is known. Re-init the claimer so it picks up the new signer.
    const reifiedSigner = teeSigner.withPortalContext({
      l1Portal: TeeEthAddress.fromString(portalAddress),
      l1ChainId: L1_CHAIN_ID,
      l2Portal: l2BridgeAddress,
      rollupVersion: BigInt(nodeInfo.rollupVersion),
    })
    await bridgeService.setTeeSigner(reifiedSigner)
    // Test-3 services share this reified signer.
    teeSignerForSdk = reifiedSigner
    await bridgeService.initializeL2ClaimerWithToken(l2BridgeAddress)

    await initializePortal(relayerWallet, publicClient, portalAddress, l2BridgeAddress)

    // Register the TEE on L1 + propagate to L2 `approved_signers`. Without
    // this, `AssertedNote::create`'s seven validation predicates fail during
    // PXE note discovery and `balance_of_private` would return 0.
    console.log("\n" + "=".repeat(60))
    console.log("REGISTERING TEE SIGNER")
    console.log("=".repeat(60))
    const bridgeArtifact = await contractService.getArtifactForContract(
      DEFAULT_CONTRACTS.assertedToken,
    )
    const extendedL1Client = createExtendedL1Client([L1_RPC_URL], RELAYER_PRIVATE_KEY, foundry)
    await registerTeeSigner({
      signer: reifiedSigner,
      portal: l1Deployment.portal,
      fixture: l1Deployment.fixture,
      nitroValidatorAddress: l1Deployment.nitroValidatorAddress,
      l2BridgeAddress,
      bridgeArtifact,
      wallet: obsidionWallet,
      relayerAccount: adminAccount,
      l1Client: extendedL1Client,
      network: Network.SANDBOX,
      feePaymentMethod: sponsoredFeePaymentMethod,
    })
    console.log(`   TEE registered successfully`)

    // -- Alice + Bob: real Schnorr signing accounts ---------------------------
    // Alice needs to be a deployed signing account so she can drive a
    // private transfer via `TokenService.sendToken`. Sourced from
    // `initialFundedAccounts[1]` so the deployed address is canonical and
    // matches what oxide's `buildSpendMetadata` derives from the same
    // `(secret, salt, signingKey)` tuple. Bob is sourced similarly from [2]
    // — recipient of Alice's transfer + sender of the L2→L1 withdraw.
    console.log("\n" + "=".repeat(60))
    console.log("DEPLOYING ALICE + BOB SIGNING ACCOUNTS")
    console.log("=".repeat(60))

    aliceData = accountsData[1]
    bobData = accountsData[2]

    const aliceDeploy = await obsidionWallet.createAdminAccount(
      aliceData.secret,
      aliceData.salt,
      undefined,
      sponsoredFeePaymentMethod,
    )
    aliceSigningAccount = aliceDeploy.account as BaseAccount
    aliceL2Address = aliceSigningAccount.getAddress()
    if (!aliceL2Address.equals(aliceData.address)) {
      throw new Error(
        `Alice deploy mismatch: expected ${aliceData.address.toString()}, got ${aliceL2Address.toString()}. The Schnorr salt/secret didn't reproduce the canonical initialFundedAccounts[1] address.`,
      )
    }
    console.log(`   Alice signing account: ${aliceL2Address.toString()}`)

    const bobDeploy = await obsidionWallet.createAdminAccount(
      bobData.secret,
      bobData.salt,
      undefined,
      sponsoredFeePaymentMethod,
    )
    bobSigningAccount = bobDeploy.account as BaseAccount
    bobL2Address = bobSigningAccount.getAddress()
    if (!bobL2Address.equals(bobData.address)) {
      throw new Error(
        `Bob deploy mismatch: expected ${bobData.address.toString()}, got ${bobL2Address.toString()}.`,
      )
    }
    console.log(`   Bob signing account: ${bobL2Address.toString()}`)

    // -- Alice's stealth identity ---------------------------------------------
    // Stealth keys are derived from Alice's secret but the L2 recipient
    // address is her deployed Schnorr account address — the stealth recipient
    // hash binds (sharedSecret, aliceL2Address), so the relayer's claim
    // mints into the real signing account.
    console.log("\n" + "=".repeat(60))
    console.log("SETTING UP ALICE'S STEALTH IDENTITY")
    console.log("=".repeat(60))

    aliceStealthKeys = deriveStealthKeys(aliceData.secret.toBigInt())
    const aliceRefundKeys = deriveRefundBaseKeys(aliceData.secret.toBigInt())
    const aliceXmtpAddress = deriveXmtpSigner(aliceData.secret.toBigInt()).address
    const viewingKeyNode = extractViewingKeyNode(aliceStealthKeys.viewingPrivateKey)
    aliceViewingKeyNodeXpriv = viewingKeyNode.privateExtendedKey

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
      IS_TEST_MODE: true,
      TAG_RESOLVER_ONLY: false,
    }

    const gatewayResult = await createGatewayApp(gatewayConfig)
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
    const sweepQueue = new JobQueue(1, relayerStore)
    const withdrawQueue = new JobQueue(50, relayerStore)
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
  }, 300_000)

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

  // Skipped: drives `POST /sweep` → `processDeposit`, which now fails closed before `submitSweep`
  // (relayer-side L2 claim retired in favor of wallet-side lazy-claim). Re-enable under Track 2.
  it.skip("should fund deposit address, sweep via relayer, and verify L2 balance", async () => {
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
      sharedSecret: sharedSecretHex,
    }
    console.log(`   Sweep body: salt=${sweepBody.salt.slice(0, 10)}...`)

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
    // Balances live on the consolidated bridge directly.
    const aliceBalance = await l2Bridge.methods
      .balance_of_private(aliceL2Address)
      .simulate({ from: aliceL2Address })
    expect(aliceBalance.result).toBe(DEPOSIT_AMOUNT)
    console.log(`   Alice L2 private balance: ${aliceBalance}`)

    // Step f: Verify the L1 deposit address has 0 balance
    const l1Balance = await bridgeService.getSweepManager().getDepositBalance(depositAddress)
    expect(l1Balance).toBe(0n)
    console.log(`   L1 deposit address balance: 0 (verified)`)
  }, 300_000)

  // -- Test 3: User-driven transfer + withdraw E2E ---------------------------
  //
  // Exercises every TEE-attested component end-to-end against real signing
  // accounts: TEE signer, DA capsules, oxide's `submit()` for both transfer
  // + withdraw, `withdrawPublished()`, archive root + outbox witness, ECDSA
  // signature on L1. Pre-state: Alice holds `DEPOSIT_AMOUNT` from test 2.
  //
  // 1. Alice transfers `DEPOSIT_AMOUNT / 2` → Bob via the rewired
  //    `TokenService.sendToken`. Asserts both private balances update.
  // 2. Bob withdraws his balance to a fresh L1 address via the rewired
  //    `TokenService.exitToL1Private`. Captures the burn tx hash +
  //    block number.
  // 3. Drives the relayer's `L1Withdrawer.withdrawToL1` against the burn —
  //    `withdrawPublished` reads the `publish_withdrawal` log, signs the
  //    final digest with the TEE, and submits `TEEPortal.withdraw`.
  // 4. Asserts the L1 recipient's ERC20 balance increased by the withdrawn
  //    amount.

  // Skipped: depends on test 2's funding, which is disabled (relayer-side claim retired). The transfer
  // + withdraw paths it exercises are covered by the SDK token suites. Re-enable under Track 2.
  it.skip("alice transfers to bob, bob withdraws to L1", async () => {
    if (!infraAvailable) return
    expect(aliceSigningAccount).toBeDefined()
    expect(bobSigningAccount).toBeDefined()

    console.log("\n Alice → Bob transfer → Bob → L1 withdraw")

    const TRANSFER_AMOUNT = DEPOSIT_AMOUNT / 2n
    const aliceResolver = makeSchnorrFixtureResolver(aliceData)
    const bobResolver = makeSchnorrFixtureResolver(bobData)

    // -- Step a: Alice constructs a TokenService bound to the deployed bridge.
    const aliceTokenService = await TokenService.create(
      obsidionWallet,
      aliceSigningAccount as unknown as Account,
      l2BridgeAddress,
      teeSignerForSdk,
    )

    // Sanity-check the pre-state Alice owns DEPOSIT_AMOUNT before transfer.
    const aliceBalanceBefore = await l2Bridge.methods
      .balance_of_private(aliceL2Address)
      .simulate({ from: aliceL2Address })
    expect(aliceBalanceBefore.result).toBe(DEPOSIT_AMOUNT)

    // -- Step b: Alice transfers half her balance to Bob via submit().
    console.log(`   Alice → Bob: ${TRANSFER_AMOUNT / 10n ** 6n} tokens`)
    const transferHandle = await aliceTokenService.sendToken(
      bobL2Address,
      TRANSFER_AMOUNT.toString(),
      {
        useRawAmount: true,
        resolveSpendMetadata: aliceResolver,
        sendOptions: {
          from: aliceL2Address,
          fee: { paymentMethod: sponsoredFeePaymentMethod },
        },
      },
    )
    const transferResult = await transferHandle.txPromise
    console.log(`   Transfer tx: ${transferResult.txHash}`)

    // -- Step c: Verify balances after transfer.
    const aliceBalanceAfter = await l2Bridge.methods
      .balance_of_private(aliceL2Address)
      .simulate({ from: aliceL2Address })
    expect(aliceBalanceAfter.result).toBe(DEPOSIT_AMOUNT - TRANSFER_AMOUNT)
    console.log(`   Alice balance after transfer: ${aliceBalanceAfter.result}`)

    const bobBalanceAfter = await l2Bridge.methods
      .balance_of_private(bobL2Address)
      .simulate({ from: bobL2Address })
    expect(bobBalanceAfter.result).toBe(TRANSFER_AMOUNT)
    console.log(`   Bob balance after transfer: ${bobBalanceAfter.result}`)

    // -- Step d: Bob exits to L1 via the merged TokenService.
    const bobTokenService = await TokenService.create(
      obsidionWallet,
      bobSigningAccount as unknown as Account,
      l2BridgeAddress,
      teeSignerForSdk,
    )

    // Fresh L1 recipient — pick a wallet we haven't funded so the pre-balance
    // is exactly 0 and the post-balance assertion is unambiguous.
    const l1RecipientPrivateKey = generatePrivateKey()
    const l1RecipientAddress = privateKeyToAccount(l1RecipientPrivateKey).address as Address
    const l1RecipientPreBalance = await publicClient.readContract({
      address: l1TokenAddress,
      abi: [
        {
          name: "balanceOf",
          type: "function",
          inputs: [{ name: "addr", type: "address" }],
          outputs: [{ name: "", type: "uint256" }],
          stateMutability: "view",
        },
      ] as const,
      functionName: "balanceOf",
      args: [l1RecipientAddress],
    })
    expect(l1RecipientPreBalance).toBe(0n)

    console.log(
      `   Bob → L1 recipient ${l1RecipientAddress}: ${TRANSFER_AMOUNT / 10n ** 6n} tokens`,
    )
    const withdrawHandle = await bobTokenService.exitToL1Private(
      EthAddress.fromString(l1RecipientAddress),
      TRANSFER_AMOUNT.toString(),
      {
        useRawAmount: true,
        resolveSpendMetadata: bobResolver,
        sendOptions: {
          from: bobL2Address,
          fee: { paymentMethod: sponsoredFeePaymentMethod },
        },
      },
    )
    const withdrawResult = await withdrawHandle.txPromise
    console.log(`   Burn tx: ${withdrawResult.txHash} (block ${withdrawResult.blockNumber})`)
    expect(withdrawResult.blockNumber).toBeDefined()

    // -- Step e: Verify Bob's balance is now 0 on L2.
    const bobBalanceAfterBurn = await l2Bridge.methods
      .balance_of_private(bobL2Address)
      .simulate({ from: bobL2Address })
    expect(bobBalanceAfterBurn.result).toBe(0n)

    // -- Step f: Drive L1Withdrawer to finalize the withdraw on L1.
    // The SDK call above only initiated the burn; the relayer's L1Withdrawer
    // consumes the L2→L1 outbox message and calls `TEEPortal.withdraw` via
    // oxide's `withdrawPublished`. In production this runs per-user via the
    // relayer's withdraw queue; here we drive it directly.
    // Re-fetch L1 addresses — `nodeInfo` lived in the `beforeAll` scope.
    const liveNodeInfo = await aztecNode.getNodeInfo()
    const l1WithdrawerConfig: L1WithdrawerConfig = {
      portalAddress,
      tokenAddress: l1TokenAddress,
      outboxAddress: liveNodeInfo.l1ContractAddresses.outboxAddress.toString() as `0x${string}`,
      rollupAddress: liveNodeInfo.l1ContractAddresses.rollupAddress.toString() as `0x${string}`,
      l1RpcUrl: L1_RPC_URL,
      relayerPrivateKey: RELAYER_PRIVATE_KEY,
      l1Chain: foundry,
      network: Network.SANDBOX,
      timeoutSeconds: 600,
      feePaymentMethod: sponsoredFeePaymentMethod,
    }
    const l1Withdrawer = new L1Withdrawer(
      aztecNode,
      obsidionWallet,
      adminAccount,
      teeSignerForSdk,
      l1WithdrawerConfig,
    )

    const l1TxHash = await l1Withdrawer.withdrawToL1({
      blockNumber: Number(withdrawResult.blockNumber),
      amount: TRANSFER_AMOUNT,
      recipient: l1RecipientAddress,
      l2BridgeAddress,
      l2TxHash: withdrawResult.txHash as `0x${string}`,
    })
    console.log(`   L1 finalize tx: ${l1TxHash}`)
    expect(l1TxHash).toMatch(/^0x[0-9a-fA-F]{64}$/)

    // -- Step g: Verify L1 recipient now holds TRANSFER_AMOUNT.
    const l1RecipientPostBalance = await publicClient.readContract({
      address: l1TokenAddress,
      abi: [
        {
          name: "balanceOf",
          type: "function",
          inputs: [{ name: "addr", type: "address" }],
          outputs: [{ name: "", type: "uint256" }],
          stateMutability: "view",
        },
      ] as const,
      functionName: "balanceOf",
      args: [l1RecipientAddress],
    })
    expect(l1RecipientPostBalance).toBe(TRANSFER_AMOUNT)
    console.log(`   L1 recipient final balance: ${l1RecipientPostBalance} ✓`)
  }, 600_000)
})
