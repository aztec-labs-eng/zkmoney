/**
 * Relayer API Integration Test (HTTP happy path)
 *
 * Starts the Express server in-process with a real BridgeService, deploys all
 * L1/L2 infrastructure, then drives the full happy path through fetch() calls
 * against the live server on a random port.
 *
 * Flow:
 *   beforeAll  – deploy L1+L2 infra, start HTTP server
 *   test 1     – POST /setup
 *   test 2     – GET  /balance/:eoaAddress  (after minting to EOA)
 *   test 3     – POST /sweep  +  poll GET /sweep/:jobId
 *   test 4     – POST /withdraw  +  poll GET /withdraw/:jobId
 *   afterAll   – close HTTP server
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
import { AztecAddress, EthAddress } from "@aztec/aztec.js/addresses"
import { computeSecretHash } from "@aztec/aztec.js/crypto"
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
  PublicKeyRegistry,
  prepareJwtFromProvider,
  encodeJwtInput,
  computeNonce,
  TokenContract,
} from "@obsidion/sdk"
import {
  Contract,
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
  generateMultipleJwts,
} from "../../../aztec-contracts/test/utils/email.js"
import type { KeyPair } from "../../../aztec-contracts/test/utils/jwt.js"
import type { ObsidionWalletTest } from "../../../aztec-contracts/src/obsidion/ObsidionWalletTest.js"
import { Schnorr } from "@aztec/foundation/crypto/schnorr"
import { GrumpkinScalar } from "@aztec/foundation/curves/grumpkin"
import { AuthWitness, computeAuthWitMessageHash } from "@aztec/aztec.js/authorization"
import { deriveMasterIncomingViewingSecretKey } from "@aztec/stdlib/keys"

import { createApp } from "../app.js"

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

describe("E2E: Relayer API HTTP happy path", () => {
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
  let jwtKeyPairs: KeyPair[]

  // Paylink args (used across tests)
  let paylinkArgs: {
    amount: bigint
    hash: FieldLike
    token: AztecAddress
    from_claimable: bigint
    until_claimable: bigint
    registry_address: AztecAddress
  }

  // Test user EOA
  const USER_SECRET_KEY = Fr.random()
  const DERIVATION_INDEX = 0
  let depositEOA: `0x${string}`

  // HTTP server
  let server: Server
  let baseUrl: string

  afterAll(async () => {
    if (restoreJwtFetch) restoreJwtFetch()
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
    console.log("INITIALIZING INFRASTRUCTURE")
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
      dataDirectory: `pxe-relayer-api-test-${Date.now()}`,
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

    // Set up JWT mocking BEFORE deploying the email registry
    const dummyPayload = createJwtPayload("test@obsidion.xyz", "0")
    const mockSetup = setupJwtMocking(dummyPayload)
    jwtKeyPairs = mockSetup.keyPairs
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

    // ── Paylink setup ─────────────────────────────────────────────────────────
    paylinkService = new PaylinkService(
      obsidionWallet,
      adminAccount,
      tokenService,
      contractService,
      emailRegistryAddress,
    )

    const commitment = await paylinkService.computeCommitmentHash(DEFAULT_CONTRACTS.sendToEmail, {
      email: "test@obsidion.xyz",
    })

    paylinkArgs = {
      amount: DEPOSIT_AMOUNT,
      hash: commitment,
      token: l2TokenAddress,
      from_claimable: BigInt(Math.floor(Date.now() / 1000)),
      until_claimable: BigInt(Math.floor(Date.now() / 1000) + 86400),
      registry_address: emailRegistryAddress,
    }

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

    // ── Start Express server on a random port ─────────────────────────────────
    console.log("\n" + "=".repeat(60))
    console.log("STARTING HTTP SERVER")
    console.log("=".repeat(60))

    const app = createApp(bridgeService)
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

  // ── Test: health check ────────────────────────────────────────────────────

  it("should return healthy status from GET /health", async () => {
    if (!infraAvailable) return

    const res = await fetch(`${baseUrl}/health`)
    expect(res.status).toBe(200)
    const data = (await res.json()) as Record<string, unknown>
    expect(data.status).toBe("ok")
    expect(data.bridgeServiceReady).toBe(true)
  })

  // ── Test: POST /setup ─────────────────────────────────────────────────────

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
    expect(typeof data.recipientHash).toBe("string")
    expect(typeof data.txHash).toBe("string")

    console.log(`   EOA: ${data.eoaAddress}`)
    console.log(`   RecipientHash: ${data.recipientHash}`)
    console.log(`   TX: ${data.txHash}`)

    // Verify on-chain
    const isInitialized = await bridgeService.isEOAInitialized(depositEOA)
    expect(isInitialized).toBe(true)
  }, 120_000)

  // ── Test: GET /balance ────────────────────────────────────────────────────

  it("should return balance via GET /balance/:eoaAddress", async () => {
    if (!infraAvailable) return

    console.log("\n📋 GET /balance")

    // Mint tokens to funder, then transfer to deposit EOA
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
    console.log(`   Transferred ${DEPOSIT_AMOUNT / 10n ** 18n} tokens to deposit EOA`)

    const res = await fetch(`${baseUrl}/balance/${depositEOA}`)
    expect(res.status).toBe(200)
    const data = (await res.json()) as { balance: string; eoaAddress: string }
    expect(data.balance).toBe(DEPOSIT_AMOUNT.toString())
    expect(data.eoaAddress).toBe(depositEOA)

    console.log(`   Balance: ${data.balance}`)
  }, 60_000)

  // ── Test: POST /sweep + poll GET /sweep/:jobId ────────────────────────────

  it("should sweep+claim via POST /sweep and poll GET /sweep/:jobId", async () => {
    if (!infraAvailable) return

    console.log("\n📋 POST /sweep")

    const initialL2Balance = await l2Token.methods
      .balance_of_private(paylinkAddress)
      .simulate({ from: paylinkAddress })
    console.log(`   Initial L2 balance: ${initialL2Balance}`)

    const body = {
      eoaAddress: depositEOA,
      recipient: paylinkAddress.toString(),
      derivationIndex: DERIVATION_INDEX,
      claimPrivate: true,
      commitment: paylinkArgs.hash.toString(),
      fromClaimable: paylinkArgs.from_claimable.toString(),
      untilClaimable: paylinkArgs.until_claimable.toString(),
      registryAddress: paylinkArgs.registry_address.toString(),
      // Paylink registration — relayer registers the contract on its PXE before sweeping
      paylinkSecret: paylinkSecret.toString(),
      paylinkAmount: paylinkArgs.amount.toString(),
      paylinkToken: paylinkArgs.token.toString(),
    }

    const postRes = await fetch(`${baseUrl}/sweep`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    })

    expect(postRes.status).toBe(200)
    const postData = (await postRes.json()) as { jobId: string; status: string }
    expect(postData.status).toBe("pending")
    expect(typeof postData.jobId).toBe("string")

    const jobId = postData.jobId
    console.log(`   Job ID: ${jobId} — polling...`)

    const result = await pollJob(baseUrl, `sweep/${jobId}`, 300_000)
    console.log(`   Sweep result:`, result)

    expect((result.result as any).amount).toBe(DEPOSIT_AMOUNT.toString())

    // Verify L2 balance increased
    const finalL2Balance = await l2Token.methods
      .balance_of_private(paylinkAddress)
      .simulate({ from: paylinkAddress })
    expect(finalL2Balance).toBe(initialL2Balance + DEPOSIT_AMOUNT)
    console.log(`   L2 balance increased from ${initialL2Balance} to ${finalL2Balance}`)

    // Verify EOA is now empty
    const finalL1Balance = await bridgeService.getDepositBalance(depositEOA)
    expect(finalL1Balance).toBe(0n)
    console.log("   L1 deposit EOA is empty")
  }, 300_000)

  // ── Test: POST /withdraw + poll GET /withdraw/:jobId ─────────────────────

  it("should finalize withdrawal via POST /withdraw and poll GET /withdraw/:jobId", async () => {
    if (!infraAvailable) return

    console.log("\n📋 POST /withdraw (after paylink claim)")

    // ── Build and submit the claim() tx on the paylink contract ──────────────
    const noncePreimage = Fr.random().toBigInt()
    const nonce = computeNonce(noncePreimage, adminAccount.getAddress().toBigInt())

    const jwtPayload = createJwtPayload("test@obsidion.xyz", nonce)
    const [jwt] = generateMultipleJwts([jwtPayload], jwtKeyPairs)

    const publicKeyRegistry = new PublicKeyRegistry()
    const { input } = await prepareJwtFromProvider(jwt, noncePreimage, publicKeyRegistry, "google")
    const encodedJwt = encodeJwtInput(input)

    // Reconstruct paylink contract
    const l1SendToEmailArtifact = await contractService.getArtifactForContract(
      DEFAULT_CONTRACTS.l1SendToEmail,
    )
    const paylinkContract = Contract.at(paylinkAddress, l1SendToEmailArtifact, obsidionWallet)

    // Build authwit: L1SendToEmail authorizes bridge to burn_private
    const tokenArtifact = await contractService.getArtifactForContract(DEFAULT_CONTRACTS.USDC)
    const tokenContract = Contract.at(l2TokenAddress, tokenArtifact, obsidionWallet)
    const burnCall = tokenContract.methods.burn_private(paylinkAddress, DEPOSIT_AMOUNT, 0)
    const chainInfo = await obsidionWallet.getChainInfo()
    const messageHash = await computeAuthWitMessageHash(
      { caller: l2BridgeAddress, action: burnCall },
      chainInfo,
    )
    const signingKey = GrumpkinScalar.fromBuffer(
      deriveMasterIncomingViewingSecretKey(paylinkSecret).toBuffer(),
    )
    const schnorr = new Schnorr()
    const signature = await schnorr.constructSignature(messageHash.toBuffer(), signingKey)
    const authwit = new AuthWitness(messageHash, [...signature.toBuffer()])

    const l1RecipientEthAddress = EthAddress.fromString(funderWallet.account.address)

    const tx = await paylinkContract.methods
      .claim(
        encodedJwt,
        l2TokenAddress,
        emailRegistryAddress,
        l2BridgeAddress,
        new Fr(L1_CHAIN_ID),
        l1RecipientEthAddress,
        EthAddress.fromString(portalAddress),
      )
      .send({
        from: adminAccount.getAddress(),
        authWitnesses: [authwit],
        fee: { paymentMethod: sponsoredFeePaymentMethod },
      })

    expect(tx.status).toBe("checkpointed")
    const blockNumber = tx.blockNumber!
    console.log(`   Claim TX: ${tx.txHash.toString()}  block: ${blockNumber}`)

    // ── Check initial L1 recipient balance ─────────────────────────────────
    const balanceOfAbi = [
      {
        name: "balanceOf",
        type: "function",
        inputs: [{ name: "account", type: "address" }],
        outputs: [{ name: "", type: "uint256" }],
        stateMutability: "view",
      },
    ] as const

    const initialL1Balance = (await publicClient.readContract({
      address: l1TokenAddress,
      abi: balanceOfAbi,
      functionName: "balanceOf",
      args: [funderWallet.account.address],
    })) as bigint
    console.log(`   Initial L1 recipient balance: ${initialL1Balance / 10n ** 18n} tokens`)

    // ── POST /withdraw ─────────────────────────────────────────────────────
    const postRes = await fetch(`${baseUrl}/withdraw`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        blockNumber,
        amount: DEPOSIT_AMOUNT.toString(),
        recipient: funderWallet.account.address,
      }),
    })

    expect(postRes.status).toBe(200)
    const postData = (await postRes.json()) as { jobId: string; status: string }
    expect(postData.status).toBe("pending")
    expect(typeof postData.jobId).toBe("string")

    const jobId = postData.jobId
    console.log(`   Job ID: ${jobId} — polling...`)

    const result = await pollJob(baseUrl, `withdraw/${jobId}`, 300_000)
    console.log(`   Withdraw result:`, result)

    // ── Verify L1 balance increased ────────────────────────────────────────
    const finalL1Balance = (await publicClient.readContract({
      address: l1TokenAddress,
      abi: balanceOfAbi,
      functionName: "balanceOf",
      args: [funderWallet.account.address],
    })) as bigint

    expect(finalL1Balance).toBe(initialL1Balance + DEPOSIT_AMOUNT)
    console.log(`   L1 recipient received ${DEPOSIT_AMOUNT / 10n ** 18n} tokens`)
  }, 300_000)
})
