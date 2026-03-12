// E2E test: 3-party Twitter paylink flow (Alice → Bob via relayer)
//
// Alice deposits L1→L2 and creates a paylink committed to Bob's Twitter handle.
// Bob (a separate user with his own PXE) claims Alice's paylink L2→L1 via zkTLS.
//
// Participants:
//   - Relayer: owns BridgeService, deploys L1+L2 infra, sponsors gas
//   - Alice (depositor): separate PXE, deposits L1→L2 into a Twitter paylink for Bob
//   - Bob (claimer): separate PXE, claims Alice's paylink using zkTLS attestation
//
// Flow:
//   1. Alice computes paylink committed to Bob's Twitter handle ("niallinio")
//   2. POST /setup  →  relayer registers Alice's deposit EOA on L1
//   3. Alice funds deposit EOA on L1
//   4. GET /balance  →  verify balance via relayer
//   5. POST /sweep   →  relayer sweeps L1 → L2 into Alice's paylink
//   6. Verify L2 paylink balance
//   7. Bob registers Alice's paylink on his PXE
//   8. Bob calls L1TwitterTLS.claim() with zkTLS attestation → L2→L1 outbox message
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
  TokenService,
  DEFAULT_CONTRACTS,
  getSponsoredFeePaymentMethod,
  getSponsoredFPCInstance,
  ObsidionWallet,
} from "@obsidion/sdk"
import { createApp } from "../../../backend/bridge-relayer/app.js"
import { setupAdditionalPXE } from "../utils/helper.js"
import { createMockAttestedLedger } from "../utils/mockAttestedLedger.js"
import type { ObsidionWalletTest } from "../../src/obsidion/ObsidionWalletTest.js"
import { AccountManager } from "@aztec/aztec.js/wallet"
import { SponsoredFPCContractArtifact } from "@aztec/noir-contracts.js/SponsoredFPC"

import {
  type AttestationFile,
  parseHashingData,
} from "../../src/twitter/att_verifier_parsing/src/index.js"
import { attestation2 } from "../payToEmail/twitterTLSFixture.js"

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

// ── Per-user context types (Twitter-specific) ────────────────────────────────

/** Full depositor context (Alice) — includes Twitter paylink creation fields */
interface TwitterDepositorCtx {
  name: string
  secretKey: Fr
  derivationIndex: number
  wallet: ObsidionWalletTest
  account: BaseAccount
  sponsoredFeePaymentMethod: SponsoredFeePaymentMethod
  funderWallet: any
  paylinkArgs: {
    amount: bigint
    hash: FieldLike
    token: AztecAddress
    from_claimable: bigint
    until_claimable: bigint
    sender_hash: FieldLike
  }
  paylinkSecret: Fr
  paylinkAddress: AztecAddress
  paylinkInstance: ContractInstanceWithAddress
  l1SenderAddress: `0x${string}`
  depositEOA: `0x${string}`
}

/** Claimer context (Bob) */
interface TwitterClaimerCtx {
  name: string
  wallet: ObsidionWalletTest
  account: BaseAccount
  sponsoredFeePaymentMethod: SponsoredFeePaymentMethod
  funderWallet: any
}

/** Info passed from depositor to claimer about the Twitter paylink */
interface TwitterPaylinkInfo extends PaylinkInfoBase {
  paylinkArgs: TwitterDepositorCtx["paylinkArgs"]
}

// ── Test suite ────────────────────────────────────────────────────────────────

describe("E2E: 3-party bridge flow — Alice deposits, Bob claims via Twitter paylink", () => {
  let infra: TwoUserInfraContext

  // Per-user state
  let alice: TwitterDepositorCtx
  let bob: TwitterClaimerCtx

  // HTTP server
  let server: Server
  let baseUrl: string

  afterAll(async () => {
    await new Promise<void>((resolve, reject) => {
      if (!server) return resolve()
      server.close((err) => (err ? reject(err) : resolve()))
    })
  })

  // ── beforeAll: full deployment ────────────────────────────────────────────

  beforeAll(async () => {
    infra = await setupTwoUserInfra()
    if (!infra.infraAvailable) return

    // No JWT mocking, no email registry needed for Twitter

    // ── STEP 5: Alice's PXE (depositor) — Twitter-specific ──────────────────
    console.log("\n" + "=".repeat(60))
    console.log("STEP 5: Alice's PXE (Twitter depositor)")
    console.log("=".repeat(60))

    alice = await buildTwitterDepositorCtx({
      name: "Alice",
      recipientUsername: "niallinio",
      derivationIndex: 0,
      funderKey: ALICE_FUNDER_KEY,
      dataDirectory: `pxe-alice-${Date.now()}`,
      tokenDeploy: infra.tokenDeploy,
    })
    console.log(`   Alice paylink: ${alice.paylinkAddress.toString()}`)
    console.log(`   Alice EOA:     ${alice.depositEOA}`)

    // ── STEP 6: Bob's PXE (claimer) ─────────────────────────────────────────
    console.log("\n" + "=".repeat(60))
    console.log("STEP 6: Bob's PXE (Twitter claimer)")
    console.log("=".repeat(60))

    bob = await buildTwitterClaimerCtx({
      name: "Bob",
      funderKey: BOB_FUNDER_KEY,
      dataDirectory: `pxe-bob-${Date.now()}`,
      tokenDeploy: infra.tokenDeploy,
    })
    console.log(`   Bob account: ${bob.account.getAddress().toString()}`)

    // ── STEP 7: Start HTTP server ───────────────────────────────────────────
    console.log("\n" + "=".repeat(60))
    console.log("STEP 7: Start relayer HTTP server")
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

  // ── Twitter depositor context builder ──────────────────────────────────────

  async function buildTwitterDepositorCtx(opts: {
    name: string
    recipientUsername: string
    derivationIndex: number
    funderKey: `0x${string}`
    dataDirectory: string
    tokenDeploy: { instance: any; artifact: any }
  }): Promise<TwitterDepositorCtx> {
    const setup = await setupAdditionalPXE(infra.aztecNode, true, opts.dataDirectory)
    const userAccount = setup.accounts[0]

    // Register the shared bridge token so the user PXE can see private balances
    await setup.wallet.pxe.registerContract({
      instance: opts.tokenDeploy.instance as ContractInstanceWithAddress,
      artifact: opts.tokenDeploy.artifact,
    })

    const userTokenService = await TokenService.create(
      setup.wallet as unknown as ObsidionWallet,
      userAccount,
      "USDC",
      createMockAttestedLedger(),
    )

    const userPaylinkService = new PaylinkService(
      setup.wallet as unknown as ObsidionWallet,
      userAccount,
      userTokenService,
      infra.contractService,
      // No emailRegistryAddress for Twitter
    )

    const userSecretKey = Fr.random()

    const funderWallet = createWalletClient({
      account: privateKeyToAccount(opts.funderKey),
      chain: foundry,
      transport: http(L1_RPC_URL),
    })

    // Commitment is computed using the RECIPIENT's Twitter username
    const commitment = await userPaylinkService.computeCommitmentHash(
      DEFAULT_CONTRACTS.twitterTLS,
      { username: opts.recipientUsername },
    )

    const senderPrehash = BigInt(funderWallet.account.address)

    const paylinkArgs = {
      amount: DEPOSIT_AMOUNT,
      hash: commitment,
      token: infra.l2TokenAddress,
      from_claimable: BigInt(Math.floor(Date.now() / 1000) + 600),
      until_claimable: BigInt(Math.floor(Date.now() / 1000) + 86400),
      sender_hash: poseidon2Hash([senderPrehash]),
    }

    const paylinkSecret = Fr.random()
    const artifact = await infra.contractService.getArtifactForContract(
      DEFAULT_CONTRACTS.l1TwitterTLS,
    )

    // L1TwitterTLS constructor: (amount, user_hash, token, from_claimable, until_claimable, sender_hash)
    const paylinkInstance = await getContractInstanceFromInstantiationParams(artifact, {
      constructorArgs: [
        paylinkArgs.amount,
        paylinkArgs.hash,
        paylinkArgs.token,
        paylinkArgs.from_claimable,
        paylinkArgs.until_claimable,
        paylinkArgs.sender_hash,
      ],
      salt: new Fr(0n),
      publicKeys: (await deriveKeys(paylinkSecret)).publicKeys,
      deployer: infra.l2BridgeAddress,
    })
    await setup.wallet.registerContract(paylinkInstance, artifact, paylinkSecret)

    return {
      name: opts.name,
      secretKey: userSecretKey,
      derivationIndex: opts.derivationIndex,
      wallet: setup.wallet,
      account: userAccount,
      sponsoredFeePaymentMethod: setup.sponsoredFeePaymentMethod,
      funderWallet,
      paylinkArgs: {
        amount: paylinkArgs.amount,
        hash: paylinkArgs.hash,
        token: paylinkArgs.token,
        from_claimable: paylinkArgs.from_claimable,
        until_claimable: paylinkArgs.until_claimable,
        sender_hash: paylinkArgs.sender_hash,
      },
      paylinkSecret,
      paylinkAddress: paylinkInstance.address,
      paylinkInstance,
      depositEOA: infra.bridgeService.getDepositAddress(userSecretKey, opts.derivationIndex),
      l1SenderAddress: funderWallet.account.address,
    }
  }

  // ── Twitter claimer context builder ────────────────────────────────────────

  async function buildTwitterClaimerCtx(opts: {
    name: string
    funderKey: `0x${string}`
    dataDirectory: string
    tokenDeploy: { instance: any; artifact: any }
  }): Promise<TwitterClaimerCtx> {
    const setup = await setupAdditionalPXE(infra.aztecNode, true, opts.dataDirectory)

    // Create a signerless wallet (burner account for Bob)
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

    // Register the account contract on Bob's PXE
    await setup.wallet.registerContract(
      accountManager.getInstance(),
      await accountContract.getContractArtifact(),
      userAccount.getSecretKey(),
    )
    console.log("userAccount", userAccount.getAddress().toString())

    // Register contracts that L1TwitterTLS.claim() interacts with on Bob's PXE:
    // token and bridge (no email registry needed for Twitter)
    const tokenArtifactForBob = await infra.contractService.getArtifactForContract(
      DEFAULT_CONTRACTS.USDC,
    )
    await setup.wallet.pxe.registerContract({
      instance: opts.tokenDeploy.instance as ContractInstanceWithAddress,
      artifact: tokenArtifactForBob,
    })

    const bridgeArtifact = await infra.contractService.getArtifactForContract("obsidionTokenBridge")
    const bridgeInstance = await infra.aztecNode.getContract(infra.l2BridgeAddress)
    if (bridgeInstance) {
      await setup.wallet.pxe.registerContract({
        instance: bridgeInstance,
        artifact: bridgeArtifact,
      })
    }

    return {
      name: opts.name,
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

  // ── Twitter claim helper (Bob) ─────────────────────────────────────────────

  async function runTwitterClaim(
    claimer: TwitterClaimerCtx,
    paylink: TwitterPaylinkInfo,
  ): Promise<void> {
    console.log("\n" + "=".repeat(60))
    console.log(`CLAIM: ${claimer.name} (Twitter zkTLS)`)
    console.log("=".repeat(60))

    // ── 1. Register Alice's paylink contract on Bob's PXE ─────────────────────
    console.log(`\n[${claimer.name}] Register paylink on PXE`)
    const l1TwitterTLSArtifact = await infra.contractService.getArtifactForContract(
      DEFAULT_CONTRACTS.l1TwitterTLS,
    )
    await claimer.wallet.registerContract(
      paylink.paylinkInstance,
      l1TwitterTLSArtifact,
      paylink.paylinkSecret,
    )
    console.log(`   Paylink registered: ${paylink.paylinkAddress.toString()}`)

    // ── 2. Parse zkTLS attestation ────────────────────────────────────────────
    console.log(`\n[${claimer.name}] Parse zkTLS attestation`)
    const attestationFile: AttestationFile = JSON.parse(JSON.stringify(attestation2))
    const attestationData = parseHashingData(attestationFile, {
      maxResponseNum: 1,
      allowedUrls: ["https://api.x.com"],
    })

    // ── 3. Build authwit (signed with paylink secret) ─────────────────────────
    console.log(`\n[${claimer.name}] Build authwit`)
    const paylinkContract = Contract.at(
      paylink.paylinkAddress,
      l1TwitterTLSArtifact,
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

    // ── 4. Call L1TwitterTLS.claim() from Bob's account ──────────────────────
    console.log(`\n[${claimer.name}] Call L1TwitterTLS.claim()`)
    const l1RecipientEthAddress = EthAddress.fromString(claimer.funderWallet.account.address)

    const interaction = paylinkContract.methods.claim(
      attestationData.publicKeyX,
      attestationData.publicKeyY,
      attestationData.hash,
      attestationData.signature,
      attestationData.requestUrls[0],
      attestationData.allowedUrls[0],
      attestationData.dataHashes[0],
      attestationData.plainJsonResponses[0],
      attestationData.id,
      infra.l2TokenAddress,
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

  it("Alice: deposit L1 -> L2 and create Twitter paylink for Bob", async () => {
    if (!infra.infraAvailable) return
    await runDeposit({
      baseUrl,
      user: alice,
      publicClient: infra.publicClient,
      l1TokenAddress: infra.l1TokenAddress,
      l2Token: infra.l2Token,
      bridgeService: infra.bridgeService,
      senderHash: alice.paylinkArgs.sender_hash,
      l1SenderAddress: alice.l1SenderAddress,
      paylinkType: "l1TwitterTLS",
    })
  }, 300_000)

  it("Bob: claim Alice's Twitter paylink and withdraw to L1", async () => {
    if (!infra.infraAvailable) return
    await runTwitterClaim(bob, {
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
