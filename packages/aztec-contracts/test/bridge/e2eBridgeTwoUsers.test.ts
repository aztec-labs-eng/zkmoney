// E2E test: 3-party paylink flow (Alice → Bob via relayer)
//
// Alice deposits L1→L2 and creates a paylink committed to Bob's email.
// Bob (a separate user with his own PXE) claims Alice's paylink L2→L1.
//
// Participants:
//   - Relayer: owns BridgeService, deploys L1+L2 infra, sponsors gas
//   - Alice (depositor): separate PXE, deposits L1→L2 into a paylink for Bob
//   - Bob (claimer): separate PXE, claims Alice's paylink and withdraws to L1
//
// Flow:
//   1. Alice computes paylink committed to Bob's email
//   2. POST /setup  →  relayer registers Alice's deposit EOA on L1
//   3. Alice funds deposit EOA on L1
//   4. GET /balance  →  verify balance via relayer
//   5. POST /sweep   →  relayer sweeps L1 → L2 into Alice's paylink
//   6. Verify L2 paylink balance
//   7. Bob registers Alice's paylink on his PXE
//   8. Bob calls L1SendToEmail.claim() → L2→L1 outbox message
//   9. POST /withdraw  →  relayer finalises outbox proof
//  10. Verify Bob received tokens on L1
//
// Prerequisites:
//   aztec start --local-network

import { describe, it, expect, beforeAll, afterAll } from "vitest"
import type { Server } from "http"
import { createPublicClient, createWalletClient, http } from "viem"
import { privateKeyToAccount } from "viem/accounts"
import { foundry } from "viem/chains"
import { Fr } from "@aztec/aztec.js/fields"
import { AztecAddress, EthAddress } from "@aztec/aztec.js/addresses"
import { createAztecNodeClient } from "@aztec/aztec.js/node"
import type { AztecNode } from "@aztec/aztec.js/node"
import type { BaseAccount } from "@aztec/aztec.js/account"
import type { SponsoredFeePaymentMethod } from "@aztec/aztec.js/fee"
import { poseidon2Hash } from "@zkpassport/poseidon2"
import { deriveKeys } from "@aztec/aztec.js/keys"
import {
  Contract,
  getContractInstanceFromInstantiationParams,
  type ContractInstanceWithAddress,
} from "@aztec/aztec.js/contracts"
import { Schnorr } from "@aztec/foundation/crypto/schnorr"
import { GrumpkinScalar } from "@aztec/foundation/curves/grumpkin"
import { AuthWitness, computeAuthWitMessageHash } from "@aztec/aztec.js/authorization"
import { deriveMasterIncomingViewingSecretKey } from "@aztec/stdlib/keys"
import type { FieldLike } from "@aztec/aztec.js/abi"
import { SingleKeyAccountContract } from "@aztec/accounts/single_key"

import {
  deployBridgeContracts,
  initializePortal,
  mintTestTokens,
} from "../../../l1-bridge/src/index.js"
import {
  ContractService,
  PaylinkService,
  EmailRegistryService,
  TokenService,
  DEFAULT_CONTRACTS,
  PublicKeyRegistry,
  prepareJwtFromProvider,
  encodeJwtInput,
  computeNonce,
  TokenContract,
  ObsidionWallet,
  processAud,
  getSponsoredFeePaymentMethod,
  getSponsoredFPCInstance,
} from "@obsidion/sdk"
import { createRelayerBackend } from "../../../backend/bridge-relayer/src/createRelayerBackend.js"
import type { BridgeService } from "../../../backend/bridge-relayer/src/BridgeService.js"
import type { ObsidionWalletBackend } from "../../../backend/src/ObsidionWalletBackend.js"
import { createApp } from "../../../backend/bridge-relayer/app.js"
import { deployTestToken, setupAdditionalPXE } from "../utils/helper.js"
import {
  createJwtPayload,
  setupJwtMocking,
  generateMultipleJwts,
  type JwtPayload,
  GOOGLE_CLIENT_ID,
} from "../utils/email.js"
import type { KeyPair } from "../utils/jwt.js"
import type { ObsidionWalletTest } from "../../src/obsidion/ObsidionWalletTest.js"
import { AccountManager } from "@aztec/aztec.js/wallet"
import { SponsoredFPCContractArtifact } from "@aztec/noir-contracts.js/SponsoredFPC"

// ── Constants ─────────────────────────────────────────────────────────────────

const RELAYER_PRIVATE_KEY =
  "0xac0974bec39a17e36ba4a6b4d238ff944bacb478cbed5efcae784d7bf4f2ff80" as const
// Anvil accounts 1 and 2 — used as per-user L1 funding + L1 withdrawal recipients
const ALICE_FUNDER_KEY =
  "0x59c6995e998f97a5a0044966f0945389dc9e86dae88c7a8412f4603b6b78690d" as const
const BOB_FUNDER_KEY = "0x5de4111afa1a4b94908f83103eb1f1706367c2e68ca870fc3fb9a804cdab365a" as const

const L1_RPC_URL = "http://localhost:8545"
const AZTEC_NODE_URL = "http://localhost:8080"
const L1_CHAIN_ID = 31337n
const DEPOSIT_AMOUNT = 50n * 10n ** 18n // 50 tokens

// ── Minimal ABIs ──────────────────────────────────────────────────────────────

const BALANCE_OF_ABI = [
  {
    name: "balanceOf",
    type: "function",
    inputs: [{ name: "account", type: "address" }],
    outputs: [{ name: "", type: "uint256" }],
    stateMutability: "view",
  },
] as const

const ERC20_TRANSFER_ABI = [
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
    await createPublicClient({ chain: foundry, transport: http(L1_RPC_URL) }).getChainId()
    return true
  } catch {
    return false
  }
}

async function isAztecRunning(): Promise<boolean> {
  try {
    await createAztecNodeClient(AZTEC_NODE_URL).getNodeInfo()
    return true
  } catch {
    return false
  }
}

// ── Per-user context types ────────────────────────────────────────────────────

/** Full depositor context (Alice) — includes paylink creation fields */
interface DepositorCtx {
  name: string
  email: string
  secretKey: Fr
  derivationIndex: number
  wallet: ObsidionWalletTest
  account: BaseAccount
  sponsoredFeePaymentMethod: SponsoredFeePaymentMethod
  funderWallet: any
  paylinkService: PaylinkService
  tokenService: TokenService
  paylinkArgs: {
    amount: bigint
    hash: FieldLike
    token: AztecAddress
    from_claimable: bigint
    until_claimable: bigint
    registry_address: AztecAddress
  }
  paylinkSecret: Fr
  paylinkAddress: AztecAddress
  paylinkInstance: ContractInstanceWithAddress
  depositEOA: `0x${string}`
}

/** Claimer context (Bob) — no paylink creation, claims an existing paylink */
interface ClaimerCtx {
  name: string
  email: string
  wallet: ObsidionWalletTest
  account: BaseAccount
  sponsoredFeePaymentMethod: SponsoredFeePaymentMethod
  funderWallet: any
}

/** Info passed from depositor to claimer about the paylink */
interface PaylinkInfo {
  paylinkAddress: AztecAddress
  paylinkSecret: Fr
  paylinkArgs: DepositorCtx["paylinkArgs"]
  paylinkInstance: ContractInstanceWithAddress
}

// ── Test suite ────────────────────────────────────────────────────────────────

describe("E2E: 3-party bridge flow — Alice deposits, Bob claims via paylink", () => {
  let infraAvailable = false

  // Shared L1 infra
  let publicClient: any
  let relayerL1Wallet: any

  // Relayer's Aztec backend (owns BridgeService + deploys contracts)
  let aztecNode: AztecNode
  let relayerBackend: ObsidionWalletBackend
  let adminAccount: BaseAccount
  let adminFeePaymentMethod: SponsoredFeePaymentMethod

  // L1 addresses
  let policyAddress: `0x${string}`
  let portalAddress: `0x${string}`
  let l1TokenAddress: `0x${string}`
  let registryAddress: `0x${string}`

  // Shared L2 state
  let l2TokenAddress: AztecAddress
  let l2BridgeAddress: AztecAddress
  let emailRegistryAddress: AztecAddress
  let l2Token: TokenContract

  let bridgeService: BridgeService
  let contractService: ContractService

  // JWT mocking — shared JWKS; each user signs their own payload with their own nonce
  let restoreJwtFetch: (() => void) | undefined
  let jwtKeyPairs: KeyPair[]

  // Per-user state
  let alice: DepositorCtx
  let bob: ClaimerCtx
  let jwt: JwtPayload

  // HTTP server
  let server: Server
  let baseUrl: string

  afterAll(async () => {
    restoreJwtFetch?.()
    await new Promise<void>((resolve, reject) => {
      if (!server) return resolve()
      server.close((err) => (err ? reject(err) : resolve()))
    })
  })

  // ── beforeAll: full deployment ────────────────────────────────────────────

  beforeAll(async () => {
    const [anvilRunning, aztecRunning] = await Promise.all([isAnvilRunning(), isAztecRunning()])

    if (!anvilRunning || !aztecRunning) {
      console.log("\n⚠️  Infrastructure not available.")
      console.log("   Start with: aztec start --local-network\n")
      return
    }

    infraAvailable = true

    console.log("\n" + "=".repeat(60))
    console.log("INITIALIZING SHARED INFRASTRUCTURE")
    console.log("=".repeat(60))

    // ── L1 clients ────────────────────────────────────────────────────────────

    publicClient = createPublicClient({ chain: foundry, transport: http(L1_RPC_URL) })

    // ── STEP 1: Deploy L1 contracts ───────────────────────────────────────────
    console.log("\n" + "=".repeat(60))
    console.log("STEP 1: Deploy L1 contracts")
    console.log("=".repeat(60))

    aztecNode = createAztecNodeClient(AZTEC_NODE_URL)
    const nodeInfo = await aztecNode.getNodeInfo()
    registryAddress = nodeInfo.l1ContractAddresses.registryAddress.toString() as `0x${string}`

    const relayerAccount = privateKeyToAccount(RELAYER_PRIVATE_KEY)
    relayerL1Wallet = createWalletClient({
      account: relayerAccount,
      chain: foundry,
      transport: http(L1_RPC_URL),
    })

    const l1Deployment = await deployBridgeContracts(relayerL1Wallet, publicClient, registryAddress)
    policyAddress = l1Deployment.bridgePolicy
    portalAddress = l1Deployment.tokenPortal
    l1TokenAddress = l1Deployment.testToken
    console.log(`   BridgePolicy: ${policyAddress}`)
    console.log(`   TokenPortal:  ${portalAddress}`)
    console.log(`   TestERC20:    ${l1TokenAddress}`)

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
    relayerBackend = relayer.backend
    adminAccount = relayer.adminAccount
    adminFeePaymentMethod = relayer.sponsoredFeePaymentMethod
    bridgeService = relayer.bridgeService
    contractService = relayer.contractService

    const l2Bridge = await bridgeService.deployL2Bridge(
      { tokenAddress: AztecAddress.ZERO, portalAddress },
      { from: adminAccount.getAddress(), fee: { paymentMethod: adminFeePaymentMethod } },
    )
    l2BridgeAddress = l2Bridge.address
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
    l2TokenAddress = tokenDeploy.contract.address
    l2Token = tokenDeploy.contract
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
      relayerL1Wallet,
      publicClient,
      portalAddress,
      registryAddress,
      l1TokenAddress,
      l2BridgeAddress.toString() as `0x${string}`,
    )
    bridgeService.getBridgeManager().setL2BridgeAddress(l2BridgeAddress.toString() as `0x${string}`)
    console.log("   Portal initialized")

    // ── STEP 5: Email registry + JWT mocking ──────────────────────────────────
    console.log("\n" + "=".repeat(60))
    console.log("STEP 5: Deploy email registry")
    console.log("=".repeat(60))

    const APPLE_AUD = "signin.obsidion.xyz"
    const BACKEND_URL = "http://localhost:5010/email"
    const networkID = poseidon2Hash([BigInt(await aztecNode.getBlockNumber())])

    const setup = await setupAdditionalPXE(aztecNode, true, `pxe-alice-${Date.now()}`)
    const userAccount = setup.accounts[0]

    const emailRegistryService = new EmailRegistryService(
      setup.wallet as unknown as ObsidionWallet,
      userAccount,
      BACKEND_URL,
      [GOOGLE_CLIENT_ID, APPLE_AUD],
      networkID.toString(),
    )

    // Set up JWT mocking BEFORE deploying the email registry so the mock JWK keys
    // are what get fetched and registered in the contract during deployEmailRegistryAndInitialize.
    jwt = createJwtPayload("test@obsidion.xyz", "0")
    const mockSetup = setupJwtMocking(jwt)
    jwtKeyPairs = mockSetup.keyPairs
    restoreJwtFetch = mockSetup.restoreFetch

    const emailRegistry = await emailRegistryService.deployEmailRegistryAndInitialize({
      sendOptions: {
        from: userAccount.getAddress(),
        fee: { paymentMethod: adminFeePaymentMethod },
      },
    })
    emailRegistryAddress = emailRegistry.address
    console.log(`   Email registry: ${emailRegistryAddress.toString()}`)

    // ── STEP 6: Alice's PXE (depositor) ───────────────────────────────────────
    console.log("\n" + "=".repeat(60))
    console.log("STEP 6: Alice's PXE (depositor)")
    console.log("=".repeat(60))

    alice = await buildDepositorCtx({
      name: "Alice",
      email: "alice@obsidion.xyz",
      recipientEmail: "test@obsidion.xyz", // paylink is committed to BOB's email
      derivationIndex: 0,
      funderKey: ALICE_FUNDER_KEY,
      dataDirectory: `pxe-alice-${Date.now()}`,
      tokenDeploy,
      setup: {
        wallet: setup.wallet as unknown as ObsidionWallet,
        accounts: [userAccount],
        sponsoredFeePaymentMethod: adminFeePaymentMethod,
      },
    })
    console.log(`   Alice paylink: ${alice.paylinkAddress.toString()}`)
    console.log(`   Alice EOA:     ${alice.depositEOA}`)

    // ── STEP 7: Bob's PXE (claimer) ───────────────────────────────────────────
    console.log("\n" + "=".repeat(60))
    console.log("STEP 7: Bob's PXE (claimer)")
    console.log("=".repeat(60))

    bob = await buildClaimerCtx({
      name: "Bob",
      email: "test@obsidion.xyz",
      funderKey: BOB_FUNDER_KEY,
      dataDirectory: `pxe-bob-${Date.now()}`,
      tokenDeploy,
    })
    console.log(`   Bob account: ${bob.account.getAddress().toString()}`)

    // ── STEP 8: Start HTTP server ─────────────────────────────────────────────
    console.log("\n" + "=".repeat(60))
    console.log("STEP 8: Start relayer HTTP server")
    console.log("=".repeat(60))

    const app = createApp(bridgeService)
    await new Promise<void>((resolve) => {
      server = app.listen(0, () => {
        const addr = server.address() as { port: number }
        baseUrl = `http://localhost:${addr.port}`
        console.log(`   Relayer HTTP server at ${baseUrl}`)
        resolve()
      })
    })

    console.log("\n" + "=".repeat(60))
    console.log("INITIALIZATION COMPLETE")
    console.log("=".repeat(60) + "\n")
  }, 600_000)

  // ── Depositor context builder ──────────────────────────────────────────────

  async function buildDepositorCtx(opts: {
    name: string
    email: string
    recipientEmail: string // the email the paylink is committed to (Bob's)
    derivationIndex: number
    funderKey: `0x${string}`
    dataDirectory: string
    tokenDeploy: { instance: any; artifact: any }
    setup: {
      wallet: ObsidionWallet
      accounts: BaseAccount[]
      sponsoredFeePaymentMethod: SponsoredFeePaymentMethod
    }
  }): Promise<DepositorCtx> {
    // Register the shared bridge token so the user PXE can see private balances
    await opts.setup.wallet.pxe.registerContract({
      instance: opts.tokenDeploy.instance as ContractInstanceWithAddress,
      artifact: opts.tokenDeploy.artifact,
    })

    const userTokenService = await TokenService.create(
      opts.setup.wallet as unknown as ObsidionWallet,
      opts.setup.accounts[0],
    )

    const userPaylinkService = new PaylinkService(
      opts.setup.wallet as unknown as ObsidionWallet,
      opts.setup.accounts[0],
      userTokenService,
      contractService,
      emailRegistryAddress,
    )

    const userSecretKey = Fr.random()

    // Commitment is computed using the RECIPIENT's email (Bob's), not the depositor's
    const commitment = await userPaylinkService.computeCommitmentHash(
      DEFAULT_CONTRACTS.sendToEmail,
      { email: opts.recipientEmail },
    )

    const paylinkArgs = {
      amount: DEPOSIT_AMOUNT,
      hash: commitment,
      token: l2TokenAddress,
      from_claimable: BigInt(Math.floor(Date.now() / 1000)),
      until_claimable: BigInt(Math.floor(Date.now() / 1000) + 86400),
      registry_address: emailRegistryAddress,
    }

    const paylinkSecret = Fr.random()
    const artifact = await contractService.getArtifactForContract(DEFAULT_CONTRACTS.l1SendToEmail)
    const paylinkInstance = await getContractInstanceFromInstantiationParams(artifact, {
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
    await opts.setup.wallet.registerContract(paylinkInstance, artifact, paylinkSecret)

    return {
      name: opts.name,
      email: opts.email,
      secretKey: userSecretKey,
      derivationIndex: opts.derivationIndex,
      wallet: opts.setup.wallet as unknown as ObsidionWalletTest,
      account: opts.setup.accounts[0],
      sponsoredFeePaymentMethod: opts.setup.sponsoredFeePaymentMethod,
      funderWallet: createWalletClient({
        account: privateKeyToAccount(opts.funderKey),
        chain: foundry,
        transport: http(L1_RPC_URL),
      }),
      paylinkService: userPaylinkService,
      tokenService: userTokenService,
      paylinkArgs,
      paylinkSecret,
      paylinkAddress: paylinkInstance.address,
      paylinkInstance,
      depositEOA: bridgeService.getDepositAddress(userSecretKey, opts.derivationIndex),
    }
  }

  // ── Claimer context builder ────────────────────────────────────────────────

  async function buildClaimerCtx(opts: {
    name: string
    email: string
    funderKey: `0x${string}`
    dataDirectory: string
    tokenDeploy: { instance: any; artifact: any }
  }): Promise<ClaimerCtx> {
    const setup = await setupAdditionalPXE(aztecNode, true, opts.dataDirectory)
    // Use accounts[1] so Bob gets a different L2 address than Alice (accounts[0])
    // and the relayer (accounts[2])
    // const userAccount = setup.accounts[1]

    // create a signerless wallet, this is the burner account that will be used for now
    const claimerSecret = Fr.random()
    const claimerSalt = Fr.random()
    const sk = deriveMasterIncomingViewingSecretKey(claimerSecret)
    const accountContract = new SingleKeyAccountContract(GrumpkinScalar.fromBuffer(sk.toBuffer()))
    const accountManager = await AccountManager.create(
      setup.wallet,
      claimerSecret,
      accountContract,
      claimerSalt,
    )

    const sponsoredFPCInstance = await getSponsoredFPCInstance()
    await setup.wallet.pxe.registerContract({
      instance: sponsoredFPCInstance,
      artifact: SponsoredFPCContractArtifact,
    })
    const sponsoredFeePaymentMethod = await getSponsoredFeePaymentMethod(setup.wallet.pxe)

    const userAccount = await accountManager.getAccount()
    await setup.wallet.setAccounts([userAccount])
    const accountAddress = userAccount.getAddress()

    // add to the pxe
    await setup.wallet.registerContract(
      accountManager.getInstance(),
      await accountContract.getContractArtifact(),
      userAccount.getSecretKey(),
    )
    console.log("userAccount", accountAddress.toString())

    // lol, need to not do this, the singlekeyaccount does not have an initializer so this is not needed to be called
    // const deploy = await accountManager.getDeployMethod()
    // const tx = await deploy.send({
    //   from: AztecAddress.ZERO,
    //   fee: { paymentMethod: sponsoredFeePaymentMethod },
    // })
    // console.log("deploy tx", tx)

    // Register contracts that L1SendToEmail.claim() interacts with on Bob's PXE:
    // token (use DEFAULT_CONTRACTS.USDC artifact, matching spme.test.ts pattern),
    // email registry, and bridge
    const tokenArtifactForBob = await contractService.getArtifactForContract(DEFAULT_CONTRACTS.USDC)
    const tokenInstance = await setup.wallet.pxe.registerContract({
      instance: opts.tokenDeploy.instance as ContractInstanceWithAddress,
      artifact: tokenArtifactForBob,
    })

    console.log("tokenInstance", tokenInstance)

    const bridgeArtifact = await contractService.getArtifactForContract("obsidionTokenBridge")
    const bridgeInstance = await aztecNode.getContract(l2BridgeAddress)
    if (bridgeInstance) {
      await setup.wallet.pxe.registerContract({
        instance: bridgeInstance,
        artifact: bridgeArtifact,
      })
    }

    const emailRegistryArtifact = await contractService.getArtifactForContract("emailRegistry")
    const emailRegistryInstance = await aztecNode.getContract(emailRegistryAddress)
    if (emailRegistryInstance) {
      await setup.wallet.pxe.registerContract({
        instance: emailRegistryInstance,
        artifact: emailRegistryArtifact,
      })
    }

    return {
      name: opts.name,
      email: opts.email,
      wallet: setup.wallet,
      account: userAccount as unknown as BaseAccount,
      sponsoredFeePaymentMethod: setup.sponsoredFeePaymentMethod,
      funderWallet: createWalletClient({
        account: privateKeyToAccount(opts.funderKey),
        chain: foundry,
        transport: http(L1_RPC_URL),
      }),
    }
  }

  // ── Deposit helper (Alice) ─────────────────────────────────────────────────

  async function runDeposit(user: DepositorCtx): Promise<void> {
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

    const sweepRes = await fetch(`${baseUrl}/sweep`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        eoaAddress: user.depositEOA,
        recipient: user.paylinkAddress.toString(),
        derivationIndex: user.derivationIndex,
        claimPrivate: true,
        commitment: user.paylinkArgs.hash.toString(),
        fromClaimable: user.paylinkArgs.from_claimable.toString(),
        untilClaimable: user.paylinkArgs.until_claimable.toString(),
        registryAddress: user.paylinkArgs.registry_address.toString(),
        // Paylink registration — relayer registers the contract on its PXE before sweeping
        paylinkSecret: user.paylinkSecret.toString(),
        paylinkAmount: user.paylinkArgs.amount.toString(),
        paylinkToken: user.paylinkArgs.token.toString(),
      }),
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

  // ── Claim helper (Bob) ─────────────────────────────────────────────────────

  async function runClaim(claimer: ClaimerCtx, paylink: PaylinkInfo): Promise<void> {
    console.log("\n" + "=".repeat(60))
    console.log(`CLAIM: ${claimer.name}`)
    console.log("=".repeat(60))

    // ── 1. Register Alice's paylink contract on Bob's PXE ─────────────────────
    console.log(`\n[${claimer.name}] Register paylink on PXE`)
    const l1SendToEmailArtifact = await contractService.getArtifactForContract(
      DEFAULT_CONTRACTS.l1SendToEmail,
    )
    await claimer.wallet.registerContract(
      paylink.paylinkInstance,
      l1SendToEmailArtifact,
      paylink.paylinkSecret,
    )
    console.log(`   Paylink registered: ${paylink.paylinkAddress.toString()}`)

    // ── 2. Create JWT with Bob's email ────────────────────────────────────────
    console.log(`\n[${claimer.name}] Build JWT + authwit`)
    const noncePreimage = Fr.random().toBigInt()
    const nonce = computeNonce(noncePreimage, claimer.account.getAddress().toBigInt())
    const jwtPayload = createJwtPayload(claimer.email, nonce)
    console.log("jwtPayload", JSON.stringify(jwtPayload, null, 2))
    const [jwt] = generateMultipleJwts([jwtPayload], jwtKeyPairs)

    const publicKeyRegistry = new PublicKeyRegistry()
    const { input } = await prepareJwtFromProvider(jwt, noncePreimage, publicKeyRegistry, "google")
    const encodedJwt = encodeJwtInput(input)

    // ── 3. Build authwit (signed with paylink secret) ─────────────────────────
    const paylinkContract = Contract.at(
      paylink.paylinkAddress,
      l1SendToEmailArtifact,
      claimer.wallet,
    )

    const tokenArtifact = await contractService.getArtifactForContract(DEFAULT_CONTRACTS.USDC)
    const tokenContract = Contract.at(l2TokenAddress, tokenArtifact, claimer.wallet)
    const burnCall = tokenContract.methods.burn_private(paylink.paylinkAddress, DEPOSIT_AMOUNT, 0)
    const chainInfo = await claimer.wallet.getChainInfo()

    // TESTING
    const messageHash = await computeAuthWitMessageHash(
      { caller: l2BridgeAddress, action: burnCall },
      chainInfo,
    )

    const signingKey = GrumpkinScalar.fromBuffer(
      deriveMasterIncomingViewingSecretKey(paylink.paylinkSecret).toBuffer(),
    )
    const schnorr = new Schnorr()
    const signature = await schnorr.constructSignature(messageHash.toBuffer(), signingKey)
    const authwit = new AuthWitness(messageHash, [...signature.toBuffer()])

    // ── 4. Call paylink.claim() from Bob's account ────────────────────────────
    console.log(`\n[${claimer.name}] Call paylink.claim()`)
    const l1RecipientEthAddress = EthAddress.fromString(claimer.funderWallet.account.address)

    const interaction = paylinkContract.methods.claim(
      encodedJwt,
      l2TokenAddress,
      emailRegistryAddress,
      l2BridgeAddress,
      new Fr(L1_CHAIN_ID),
      l1RecipientEthAddress,
      EthAddress.fromString(portalAddress),
    )

    const sim = await interaction.simulate({
      from: claimer.account.getAddress(),
      authWitnesses: [authwit],
      fee: { paymentMethod: claimer.sponsoredFeePaymentMethod },
    })
    console.log("sim", sim)
    // This will fail, but hopefully not with the authwit assertion

    const claimTx = await interaction.send({
      from: claimer.account.getAddress(),
      authWitnesses: [authwit],
      fee: { paymentMethod: claimer.sponsoredFeePaymentMethod },
    })

    expect(claimTx.status).toBe("checkpointed")
    const claimBlockNumber = claimTx.blockNumber!
    console.log(`   Claim TX: ${claimTx.txHash.toString()}  block: ${claimBlockNumber}`)

    // ── 5. Verify paylink L2 balance is 0 ─────────────────────────────────────
    const l2BalanceAfterClaim = await l2Token.methods
      .balance_of_private(paylink.paylinkAddress)
      .simulate({ from: paylink.paylinkAddress })
    expect(l2BalanceAfterClaim).toBe(0n)
    console.log(`   Paylink L2 balance after claim: 0`)

    // ── 6. POST /withdraw — relayer finalises outbox proof on L1 ──────────────
    console.log(`\n[${claimer.name}] POST /withdraw`)

    const initialL1Balance = (await publicClient.readContract({
      address: l1TokenAddress,
      abi: BALANCE_OF_ABI,
      functionName: "balanceOf",
      args: [claimer.funderWallet.account.address],
    })) as bigint
    console.log(`   Initial L1 recipient balance: ${initialL1Balance / 10n ** 18n} tokens`)

    const withdrawRes = await fetch(`${baseUrl}/withdraw`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        blockNumber: claimBlockNumber,
        amount: DEPOSIT_AMOUNT.toString(),
        recipient: claimer.funderWallet.account.address,
      }),
    })
    expect(withdrawRes.status).toBe(200)
    const withdrawData = (await withdrawRes.json()) as { jobId: string; status: string }
    expect(withdrawData.status).toBe("pending")

    console.log(`   Withdraw job: ${withdrawData.jobId} — polling...`)
    await pollJob(baseUrl, `withdraw/${withdrawData.jobId}`)

    // ── 7. Verify Bob received tokens on L1 ───────────────────────────────────
    const finalL1Balance = (await publicClient.readContract({
      address: l1TokenAddress,
      abi: BALANCE_OF_ABI,
      functionName: "balanceOf",
      args: [claimer.funderWallet.account.address],
    })) as bigint

    expect(finalL1Balance).toBe(initialL1Balance + DEPOSIT_AMOUNT)
    console.log(
      `   L1 recipient received ${DEPOSIT_AMOUNT / 10n ** 18n} tokens` +
        `  (${initialL1Balance / 10n ** 18n} -> ${finalL1Balance / 10n ** 18n})`,
    )
  }

  // ── Tests ─────────────────────────────────────────────────────────────────

  it("relayer server is healthy", async () => {
    if (!infraAvailable) return

    const res = await fetch(`${baseUrl}/health`)
    expect(res.status).toBe(200)
    const data = (await res.json()) as { status: string; bridgeServiceReady: boolean }
    expect(data.status).toBe("ok")
    expect(data.bridgeServiceReady).toBe(true)
  })

  it("Alice and Bob have different addresses", () => {
    if (!infraAvailable) return
    expect(alice.account.getAddress().toString()).not.toBe(bob.account.getAddress().toString())
    expect(alice.paylinkAddress.toString()).not.toBe(bob.account.getAddress().toString())
  })

  it("Alice: deposit L1 -> L2 and create paylink for Bob", async () => {
    if (!infraAvailable) return
    await runDeposit(alice)
  }, 300_000)

  it("Bob: claim Alice's paylink and withdraw to L1", async () => {
    if (!infraAvailable) return
    await runClaim(bob, {
      paylinkAddress: alice.paylinkAddress,
      paylinkSecret: alice.paylinkSecret,
      paylinkArgs: alice.paylinkArgs,
      paylinkInstance: alice.paylinkInstance,
    })
  }, 300_000)

  it("paylink contract is empty after claim", async () => {
    if (!infraAvailable) return

    const balance = await l2Token.methods
      .balance_of_private(alice.paylinkAddress)
      .simulate({ from: alice.paylinkAddress })

    expect(balance).toBe(0n)
  })
})
