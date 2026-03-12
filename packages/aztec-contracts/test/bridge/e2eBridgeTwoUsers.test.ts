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
import { createWalletClient, http } from "viem"
import { privateKeyToAccount } from "viem/accounts"
import { foundry } from "viem/chains"
import { Fr } from "@aztec/aztec.js/fields"
import { AztecAddress, EthAddress } from "@aztec/aztec.js/addresses"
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
  PaylinkService,
  EmailRegistryService,
  TokenService,
  DEFAULT_CONTRACTS,
  PublicKeyRegistry,
  prepareJwtFromProvider,
  encodeJwtInput,
  computeNonce,
  ObsidionWallet,
  getSponsoredFeePaymentMethod,
  getSponsoredFPCInstance,
} from "@obsidion/sdk"
import { createApp } from "../../../backend/bridge-relayer/app.js"
import { setupAdditionalPXE } from "../utils/helper.js"
import { createMockAttestedLedger } from "../utils/mockAttestedLedger.js"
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

import {
  setupTwoUserInfra,
  runDeposit,
  pollJob,
  type TwoUserInfraContext,
  type PaylinkInfoBase,
  ALICE_FUNDER_KEY,
  BOB_FUNDER_KEY,
  L1_RPC_URL,
  L1_CHAIN_ID,
  DEPOSIT_AMOUNT,
  BALANCE_OF_ABI,
} from "./helpers/twoUserTestHarness.js"

// ── Per-user context types (email-specific) ──────────────────────────────────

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
    sender_hash: FieldLike
  }
  paylinkSecret: Fr
  paylinkAddress: AztecAddress
  l1SenderAddress: `0x${string}`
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
interface PaylinkInfo extends PaylinkInfoBase {
  paylinkArgs: DepositorCtx["paylinkArgs"]
}

// ── Test suite ────────────────────────────────────────────────────────────────

describe("E2E: 3-party bridge flow — Alice deposits, Bob claims via paylink", () => {
  let infra: TwoUserInfraContext

  // Email-specific state
  let emailRegistryAddress: AztecAddress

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
    infra = await setupTwoUserInfra()
    if (!infra.infraAvailable) return

    // ── STEP 5: Email registry + JWT mocking ──────────────────────────────────
    console.log("\n" + "=".repeat(60))
    console.log("STEP 5: Deploy email registry")
    console.log("=".repeat(60))

    const APPLE_AUD = "signin.obsidion.xyz"
    const BACKEND_URL = "http://localhost:5010/email"
    const networkID = poseidon2Hash([BigInt(await infra.aztecNode.getBlockNumber())])

    const setup = await setupAdditionalPXE(infra.aztecNode, true, `pxe-alice-${Date.now()}`)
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
        fee: { paymentMethod: infra.adminFeePaymentMethod },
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
      tokenDeploy: infra.tokenDeploy,
      setup: {
        wallet: setup.wallet as unknown as ObsidionWallet,
        accounts: [userAccount],
        sponsoredFeePaymentMethod: infra.adminFeePaymentMethod,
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
      tokenDeploy: infra.tokenDeploy,
    })
    console.log(`   Bob account: ${bob.account.getAddress().toString()}`)

    // ── STEP 8: Start HTTP server ─────────────────────────────────────────────
    console.log("\n" + "=".repeat(60))
    console.log("STEP 8: Start relayer HTTP server")
    console.log("=".repeat(60))

    const app = createApp(infra.bridgeService)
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
      "USDC",
      createMockAttestedLedger(),
    )

    const userPaylinkService = new PaylinkService(
      opts.setup.wallet as unknown as ObsidionWallet,
      opts.setup.accounts[0],
      userTokenService,
      infra.contractService,
      emailRegistryAddress,
    )

    const userSecretKey = Fr.random()

    const funderWallet = createWalletClient({
      account: privateKeyToAccount(opts.funderKey),
      chain: foundry,
      transport: http(L1_RPC_URL),
    })

    const senderPrehash = BigInt(funderWallet.account.address)

    // Commitment is computed using the RECIPIENT's email (Bob's), not the depositor's
    const commitment = await userPaylinkService.computeCommitmentHash(
      DEFAULT_CONTRACTS.sendToEmail,
      { email: opts.recipientEmail },
    )

    const paylinkArgs = {
      amount: DEPOSIT_AMOUNT,
      hash: commitment,
      token: infra.l2TokenAddress,
      from_claimable: BigInt(Math.floor(Date.now() / 1000)),
      until_claimable: BigInt(Math.floor(Date.now() / 1000) + 86400),
      registry_address: emailRegistryAddress,
      sender_hash: poseidon2Hash([senderPrehash]),
    }

    const paylinkSecret = Fr.random()
    const artifact = await infra.contractService.getArtifactForContract(
      DEFAULT_CONTRACTS.l1SendToEmail,
    )
    const paylinkInstance = await getContractInstanceFromInstantiationParams(artifact, {
      constructorArgs: [
        paylinkArgs.amount,
        paylinkArgs.hash,
        paylinkArgs.token,
        paylinkArgs.registry_address,
        paylinkArgs.from_claimable,
        paylinkArgs.until_claimable,
        paylinkArgs.sender_hash,
      ],
      salt: new Fr(0n),
      publicKeys: (await deriveKeys(paylinkSecret)).publicKeys,
      deployer: infra.l2BridgeAddress,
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
      l1SenderAddress: funderWallet.account.address,
      paylinkAddress: paylinkInstance.address,
      paylinkInstance,
      depositEOA: infra.bridgeService.getDepositAddress(userSecretKey, opts.derivationIndex),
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
    const setup = await setupAdditionalPXE(infra.aztecNode, true, opts.dataDirectory)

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

    // add to the pxe
    await setup.wallet.registerContract(
      accountManager.getInstance(),
      await accountContract.getContractArtifact(),
      userAccount.getSecretKey(),
    )
    console.log("userAccount", userAccount.getAddress().toString())

    // Register contracts that L1SendToEmail.claim() interacts with on Bob's PXE:
    // token (use DEFAULT_CONTRACTS.USDC artifact, matching spme.test.ts pattern),
    // email registry, and bridge
    const tokenArtifactForBob = await infra.contractService.getArtifactForContract(
      DEFAULT_CONTRACTS.USDC,
    )
    const tokenInstance = await setup.wallet.pxe.registerContract({
      instance: opts.tokenDeploy.instance as ContractInstanceWithAddress,
      artifact: tokenArtifactForBob,
    })

    console.log("tokenInstance", tokenInstance)

    const bridgeArtifact = await infra.contractService.getArtifactForContract("obsidionTokenBridge")
    const bridgeInstance = await infra.aztecNode.getContract(infra.l2BridgeAddress)
    if (bridgeInstance) {
      await setup.wallet.pxe.registerContract({
        instance: bridgeInstance,
        artifact: bridgeArtifact,
      })
    }

    const emailRegistryArtifact = await infra.contractService.getArtifactForContract(
      "emailRegistry",
    )
    const emailRegistryInstance = await infra.aztecNode.getContract(emailRegistryAddress)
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
      sponsoredFeePaymentMethod,
      funderWallet: createWalletClient({
        account: privateKeyToAccount(opts.funderKey),
        chain: foundry,
        transport: http(L1_RPC_URL),
      }),
    }
  }

  // ── Claim helper (Bob) ─────────────────────────────────────────────────────

  async function runClaim(claimer: ClaimerCtx, paylink: PaylinkInfo): Promise<void> {
    console.log("\n" + "=".repeat(60))
    console.log(`CLAIM: ${claimer.name}`)
    console.log("=".repeat(60))

    // ── 1. Register Alice's paylink contract on Bob's PXE ─────────────────────
    console.log(`\n[${claimer.name}] Register paylink on PXE`)
    const l1SendToEmailArtifact = await infra.contractService.getArtifactForContract(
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
    const [jwtToken] = generateMultipleJwts([jwtPayload], jwtKeyPairs)

    const publicKeyRegistry = new PublicKeyRegistry()
    const { input } = await prepareJwtFromProvider(
      jwtToken,
      noncePreimage,
      publicKeyRegistry,
      "google",
    )
    const encodedJwt = encodeJwtInput(input)

    // ── 3. Build authwit (signed with paylink secret) ─────────────────────────
    const paylinkContract = Contract.at(
      paylink.paylinkAddress,
      l1SendToEmailArtifact,
      claimer.wallet,
    )

    const tokenArtifact = await infra.contractService.getArtifactForContract(DEFAULT_CONTRACTS.USDC)
    const tokenContract = Contract.at(infra.l2TokenAddress, tokenArtifact, claimer.wallet)
    const burnCall = tokenContract.methods.burn_private(paylink.paylinkAddress, DEPOSIT_AMOUNT, 0)
    const chainInfo = await claimer.wallet.getChainInfo()

    const messageHash = await computeAuthWitMessageHash(
      { caller: infra.l2BridgeAddress, action: burnCall },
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
      infra.l2TokenAddress,
      emailRegistryAddress,
      infra.l2BridgeAddress,
      new Fr(L1_CHAIN_ID),
      l1RecipientEthAddress,
      EthAddress.fromString(infra.portalAddress),
    )

    const sim = await interaction.simulate({
      from: claimer.account.getAddress(),
      authWitnesses: [authwit],
      fee: { paymentMethod: claimer.sponsoredFeePaymentMethod },
    })
    console.log("sim", sim)

    const claimTx = await interaction.send({
      from: claimer.account.getAddress(),
      authWitnesses: [authwit],
      fee: { paymentMethod: claimer.sponsoredFeePaymentMethod },
    })

    expect(claimTx.status).toBe("checkpointed")
    const claimBlockNumber = claimTx.blockNumber!
    console.log(`   Claim TX: ${claimTx.txHash.toString()}  block: ${claimBlockNumber}`)

    // ── 5. Verify paylink L2 balance is 0 ─────────────────────────────────────
    const l2BalanceAfterClaim = await infra.l2Token.methods
      .balance_of_private(paylink.paylinkAddress)
      .simulate({ from: paylink.paylinkAddress })
    expect(l2BalanceAfterClaim).toBe(0n)
    console.log(`   Paylink L2 balance after claim: 0`)

    // ── 6. POST /withdraw — relayer finalises outbox proof on L1 ──────────────
    console.log(`\n[${claimer.name}] POST /withdraw`)

    const initialL1Balance = (await infra.publicClient.readContract({
      address: infra.l1TokenAddress,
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
    const finalL1Balance = (await infra.publicClient.readContract({
      address: infra.l1TokenAddress,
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
    if (!infra.infraAvailable) return

    const res = await fetch(`${baseUrl}/health`)
    expect(res.status).toBe(200)
    const data = (await res.json()) as { status: string; bridgeServiceReady: boolean }
    expect(data.status).toBe("ok")
    expect(data.bridgeServiceReady).toBe(true)
  })

  it("Alice and Bob have different addresses", () => {
    if (!infra.infraAvailable) return
    expect(alice.account.getAddress().toString()).not.toBe(bob.account.getAddress().toString())
    expect(alice.paylinkAddress.toString()).not.toBe(bob.account.getAddress().toString())
  })

  it("Alice: deposit L1 -> L2 and create paylink for Bob", async () => {
    if (!infra.infraAvailable) return
    await runDeposit({
      baseUrl,
      paylinkType: "l1SendToEmail",
      user: alice,
      publicClient: infra.publicClient,
      l1TokenAddress: infra.l1TokenAddress,
      l2Token: infra.l2Token,
      bridgeService: infra.bridgeService,
      senderHash: alice.paylinkArgs.sender_hash,
      l1SenderAddress: alice.l1SenderAddress,
      sweepBodyExtra: {
        registryAddress: alice.paylinkArgs.registry_address.toString(),
      },
    })
  }, 300_000)

  it("Bob: claim Alice's paylink and withdraw to L1", async () => {
    if (!infra.infraAvailable) return
    await runClaim(bob, {
      paylinkAddress: alice.paylinkAddress,
      paylinkSecret: alice.paylinkSecret,
      paylinkArgs: alice.paylinkArgs,
      paylinkInstance: alice.paylinkInstance,
    })
  }, 300_000)

  it("paylink contract is empty after claim", async () => {
    if (!infra.infraAvailable) return

    const balance = await infra.l2Token.methods
      .balance_of_private(alice.paylinkAddress)
      .simulate({ from: alice.paylinkAddress })

    expect(balance).toBe(0n)
  })
})
