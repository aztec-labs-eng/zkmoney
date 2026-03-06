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
  encodeAbiParameters,
  getAddress,
} from "viem"
import { privateKeyToAccount } from "viem/accounts"
import { foundry } from "viem/chains"
import { Fr } from "@aztec/aztec.js/fields"
import { AztecAddress, CompleteAddress } from "@aztec/aztec.js/addresses"
import { createAztecNodeClient } from "@aztec/aztec.js/node"
import { SponsoredFeePaymentMethod } from "@aztec/aztec.js/fee"
import type { AztecNode } from "@aztec/aztec.js/node"
import type { BaseAccount } from "@aztec/aztec.js/account"
import { getInitialTestAccountsData } from "@aztec/accounts/testing"
import { SponsoredFPCContractArtifact } from "@aztec/noir-contracts.js/SponsoredFPC"
import { deriveKeys } from "@aztec/aztec.js/keys"
import { computeAddress } from "@aztec/stdlib/keys"
import { secp256k1 } from "@noble/curves/secp256k1.js"
import { sha256 } from "@noble/hashes/sha256"
import { bytesToHex } from "@noble/hashes/utils"

import { deployTestToken } from "../../../aztec-contracts/test/utils/helper.js"

import {
  deployBridgeContracts,
  initializePortal,
  mintTestTokens,
  loadArtifact,
  deriveStealthKeys,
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
} from "@obsidion/sdk"

import { ObsidionWalletBackend } from "../../src/ObsidionWalletBackend.js"
import { BridgeService, type BridgeServiceConfig } from "../src/BridgeService.js"
import { createApp } from "../app.js"
import { createApp as createGatewayApp } from "../../ens-gateway/app.js"
import type { GatewayConfig } from "../../ens-gateway/src/utils/config.js"
import UserStore from "../../ens-gateway/src/stores/UserStore.js"
import StealthAddressStore from "../../ens-gateway/src/stores/StealthAddressStore.js"
import type { ObsidionWalletTest } from "../../../aztec-contracts/src/obsidion/ObsidionWalletTest.js"

// -- Constants ---------------------------------------------------------------

const RELAYER_PRIVATE_KEY =
  "0xac0974bec39a17e36ba4a6b4d238ff944bacb478cbed5efcae784d7bf4f2ff80" as const
const FUNDER_PRIVATE_KEY =
  "0x59c6995e998f97a5a0044966f0945389dc9e86dae88c7a8412f4603b6b78690d" as const
// Anvil account #2 — used as the CCIP-Read gateway signer
const GATEWAY_SIGNER_PRIVATE_KEY =
  "0x5de4111afa1a4b94908f83103eb1f1706367c2e68ca870fc3fb9a804cdab365a" as const

const L1_RPC_URL = "http://localhost:8545"
const AZTEC_NODE_URL = "http://localhost:8080"
const L1_CHAIN_ID = 31337n

const DEPOSIT_AMOUNT = 100n * 10n ** 18n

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

function dnsEncodeName(name: string): `0x${string}` {
  const labels = name.split(".")
  let hex = ""
  for (const label of labels) {
    const encoded = new TextEncoder().encode(label)
    hex += encoded.length.toString(16).padStart(2, "0")
    for (const b of encoded) {
      hex += b.toString(16).padStart(2, "0")
    }
  }
  hex += "00"
  return `0x${hex}` as `0x${string}`
}

function buildCcipCallData(username: string): `0x${string}` {
  const dnsName = dnsEncodeName(`${username}.zk.money`)
  // addr(bytes32) selector + dummy namehash
  const innerData =
    "0x3b3b57de0000000000000000000000000000000000000000000000000000000000000000" as `0x${string}`
  return encodeAbiParameters(
    [
      { type: "bytes", name: "name" },
      { type: "bytes", name: "data" },
    ],
    [dnsName, innerData],
  )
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
  let portalAddress: `0x${string}`
  let l1TokenAddress: `0x${string}`
  let registryAddress: `0x${string}`
  let factoryAddress: `0x${string}`
  let resolverAddress: `0x${string}`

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
  let aliceL2Address: AztecAddress

  // HTTP servers
  let relayerServer: Server
  let relayerBaseUrl: string
  let gatewayServer: Server
  let gatewayBaseUrl: string
  let sweepPoller: ReturnType<typeof createGatewayApp>["sweepPoller"]

  // Deposit address resolved via CCIP-Read
  let depositAddress: `0x${string}`
  let stealthRecord: ReturnType<typeof StealthAddressStore.getAddress>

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
    UserStore.clearAll()
    StealthAddressStore.clearAll()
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

    // Clear stores from previous runs
    UserStore.clearAll()
    StealthAddressStore.clearAll()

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
    console.log(`   Aztec registry: ${registryAddress}`)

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
    adminAccount = account
    console.log(`   Admin account: ${adminAccount.getAddress().toString()}`)

    // -- ContractService ------------------------------------------------------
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

    const l2BridgePlaceholder = ("0x" + "00".repeat(32)) as `0x${string}`
    const bridgeServiceConfig: BridgeServiceConfig = {
      l1Config: {
        l1RpcUrl: L1_RPC_URL,
        chainId: L1_CHAIN_ID,
        policyAddress: l1Deployment.bridgePolicy,
        portalAddress,
        tokenAddress: l1TokenAddress,
        l2BridgeAddress: l2BridgePlaceholder,
      },
      relayerPrivateKey: RELAYER_PRIVATE_KEY,
      l1Chain: foundry,
      l1ChainId: L1_CHAIN_ID,
      l2TimeoutSeconds: 300,
      isSandbox: true,
      factoryAddress,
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
      l2BridgeAddress.toString() as `0x${string}`,
    )

    bridgeService.getBridgeManager().setL2BridgeAddress(l2BridgeAddress.toString() as `0x${string}`)

    // -- Alice's stealth identity ---------------------------------------------
    console.log("\n" + "=".repeat(60))
    console.log("SETTING UP ALICE'S STEALTH IDENTITY")
    console.log("=".repeat(60))

    aliceStealthKeys = deriveStealthKeys(aliceSecret.toBigInt())
    const viewingKeyNode = extractViewingKeyNode(aliceStealthKeys.viewingPrivateKey)
    aliceViewingKeyNodeXpriv = viewingKeyNode.privateExtendedKey

    // Derive Alice's L2 Aztec address
    const aliceKeys = await deriveKeys(aliceSecret)
    const partialAddress = Fr.random() // Partial address for the "account contract"
    aliceL2Address = await computeAddress(aliceKeys.publicKeys, partialAddress)

    // Register Alice as a recipient on the PXE so balance_of_private works
    const aliceCompleteAddress = await CompleteAddress.create(
      aliceL2Address,
      aliceKeys.publicKeys,
      partialAddress,
    )
    await obsidionWallet.pxe.registerAccount(aliceSecret, aliceCompleteAddress.partialAddress)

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
      args: [signerAccount.address, [`http://localhost:${gatewayPort}/{sender}/{data}`], 300n],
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
      factoryAddress,
      portalAddress,
      tokenAddress: l1TokenAddress,
      refundAddress: relayerWallet.account.address,
      relayerUrl: "http://localhost:0", // will be set after relayer starts
      port: gatewayPort,
      responseTtl: 300,
      sweepPollInterval: 999_999_999, // disabled — we trigger manually
      resolverAddress,
    }

    const gatewayResult = createGatewayApp(gatewayConfig)
    sweepPoller = gatewayResult.sweepPoller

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

    const relayerApp = createApp(bridgeService)
    await new Promise<void>((resolve) => {
      relayerServer = relayerApp.listen(0, () => {
        const addr = relayerServer.address() as { port: number }
        relayerBaseUrl = `http://localhost:${addr.port}`
        console.log(`   Bridge relayer listening at ${relayerBaseUrl}`)
        resolve()
      })
    })

    // -- Register Alice via POST /register ------------------------------------
    console.log("\n" + "=".repeat(60))
    console.log("REGISTERING ALICE")
    console.log("=".repeat(60))

    // Compute registration signature
    const messagePreimage = new TextEncoder().encode(
      `OBSIDION_ENS_REGISTER:alice${
        aliceStealthKeys.spendingPublicKey
      }${aliceL2Address.toString()}${aliceViewingKeyNodeXpriv}`,
    )
    const messageHash = sha256(messagePreimage)
    const privKeyBytes = bigIntToBytes32(aliceStealthKeys.spendingPrivateKey)
    const registrationSignature = buildRegistrationSignature(
      secp256k1,
      messageHash,
      privKeyBytes,
      aliceStealthKeys.spendingPublicKey,
    )

    const regRes = await fetch(`${gatewayBaseUrl}/register`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        username: "alice",
        spendingPublicKey: aliceStealthKeys.spendingPublicKey,
        l2Address: aliceL2Address.toString(),
        viewingKeyNodeXpriv: aliceViewingKeyNodeXpriv,
        signature: registrationSignature,
      }),
    })
    const regData = await regRes.json()
    console.log(`   Registration: ${regRes.status}`, regData)
    expect(regRes.status).toBe(200)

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

    // Step b: Call resolver's resolve() — should revert with OffchainLookup
    try {
      await publicClient.readContract({
        address: resolverAddress,
        abi: ObsidionStealthResolverAbi,
        functionName: "resolve",
        args: [dnsEncodeName("alice.zk.money"), "0x3b3b57de" + "00".repeat(32)],
      })
    } catch (err: any) {
      console.log("   Error:", JSON.stringify(err, null, 2))
      const errData = err.walk?.()?.data ?? err.data
      console.log("   Error data:", errData)
      const isOffchainLookup =
        errData !== undefined ||
        String(err).includes("OffchainLookup") ||
        err.cause?.data?.errorName === "OffchainLookup"
      expect(isOffchainLookup).toBe(true)
      console.log("   OffchainLookup revert received")
    }

    // Step c: Call the gateway GET /{resolverAddress}/{callData}
    const gatewayRes = await fetch(`${gatewayBaseUrl}/${resolverAddress}/${callData}`)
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
    const pending = StealthAddressStore.getPendingAddresses()
    expect(pending.length).toBeGreaterThan(0)
    stealthRecord = StealthAddressStore.getAddress(depositAddress)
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
    console.log(`   Transferred ${DEPOSIT_AMOUNT / 10n ** 18n} tokens to deposit address`)

    // Step b: Register bridge contracts on PXE
    await bridgeService.registerBridgeContracts()

    // Step c: POST /sweep-stealth to the relayer
    const sweepBody = {
      salt: stealthRecord!.salt,
      recipientHash: stealthRecord!.recipientHash,
      refundAddress: stealthRecord!.refundAddress,
      recipient: stealthRecord!.recipient,
      stealthTag: stealthRecord!.stealthTag,
      sharedSecret: stealthRecord!.sharedSecret,
      nonce: stealthRecord!.nonce,
      // No paylink params — this is a direct ENS deposit
    }

    // TODO: we have the sweeper polling for resolved addresses, in this case we should not have to call the resolver.

    const postRes = await fetch(`${relayerBaseUrl}/sweep-stealth`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(sweepBody),
    })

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
    expect(aliceBalance).toBe(DEPOSIT_AMOUNT)
    console.log(`   Alice L2 private balance: ${aliceBalance}`)

    // Step f: Verify the L1 deposit address has 0 balance
    const l1Balance = await bridgeService.getSweepManager().getDepositBalance(depositAddress)
    expect(l1Balance).toBe(0n)
    console.log(`   L1 deposit address balance: 0 (verified)`)
  }, 300_000)
})

// -- Utility -----------------------------------------------------------------

function bigIntToBytes32(value: bigint): Uint8Array {
  const bytes = new Uint8Array(32)
  let remaining = value
  for (let i = 31; i >= 0; i--) {
    bytes[i] = Number(remaining & 0xffn)
    remaining >>= 8n
  }
  return bytes
}

/**
 * Build 65-byte registration signature (r || s || recovery) compatible with
 * register route. Works with @noble/curves v1 (sign returns { r, s, recovery })
 * and v2 (sign returns 64-byte Uint8Array).
 */
function buildRegistrationSignature(
  curve: {
    sign: (
      msg: Uint8Array,
      priv: Uint8Array,
    ) => Uint8Array | { r: bigint; s: bigint; recovery: number }
    Signature: new (r: bigint, s: bigint) => {
      addRecoveryBit: (v: number) => {
        recoverPublicKey: (msg: Uint8Array) => { toHex: (compressed: boolean) => string }
      }
    }
  },
  messageHash: Uint8Array,
  privateKey: Uint8Array,
  expectedPublicKey: `0x${string}`,
): `0x${string}` {
  const raw = curve.sign(messageHash, privateKey)
  let rBytes: string
  let sBytes: string
  let v: number

  if (raw instanceof Uint8Array && raw.length === 64) {
    const r = raw.slice(0, 32)
    const s = raw.slice(32, 64)
    rBytes = bytesToHex(r)
    sBytes = bytesToHex(s)
    const expectedPub = expectedPublicKey.toLowerCase().replace(/^0x/, "")
    v = 0
    for (const recovery of [0, 1]) {
      const sig = new curve.Signature(
        BigInt(`0x${bytesToHex(r)}`),
        BigInt(`0x${bytesToHex(s)}`),
      ).addRecoveryBit(recovery)
      const recovered = sig.recoverPublicKey(messageHash).toHex(true)
      if (recovered === expectedPub) {
        v = recovery
        break
      }
    }
  } else {
    const obj = raw as { r: bigint; s: bigint; recovery: number }
    rBytes = obj.r.toString(16).padStart(64, "0")
    sBytes = obj.s.toString(16).padStart(64, "0")
    v = obj.recovery
  }

  return `0x${rBytes}${sBytes}${v.toString(16).padStart(2, "0")}` as `0x${string}`
}
