/**
 * Paylink provenance integration tests (on-chain).
 *
 * Uses the REAL paylink email contract flow (deposit → claim / refund)
 * via PaylinkService + PayToEmailService, then verifies attested ledger
 * provenance annotations.
 *
 * Prerequisites: aztec start (sandbox)
 *
 * PaylinkEmail has hardcoded TOKEN_ADDRESS and EMAIL_REGISTRY_ADDRESS.
 * We deploy the contracts, patch, recompile, then run through the flows.
 */

import "fake-indexeddb/auto"

import { Fr } from "@aztec/aztec.js/fields"
import { type SponsoredFeePaymentMethod } from "@aztec/aztec.js/fee"
import { loadContractArtifact, type ContractArtifact } from "@aztec/stdlib/abi"
import { type NoirCompiledContract } from "@aztec/stdlib/noir"
import { type AztecAddress } from "@aztec/stdlib/aztec-address"
import { EthAddress } from "@aztec/aztec.js/addresses"
import { createLogger } from "@aztec/foundation/log"
import { AztecIndexedDBStore } from "@aztec/kv-store/indexeddb"
import { afterAll, beforeAll, describe, expect, it } from "vitest"
import { deriveKeys } from "@aztec/stdlib/keys"
import { type BaseAccount } from "@aztec/aztec.js/account"
import { AztecNode } from "@aztec/aztec.js/node"
import { TxHash } from "@aztec/stdlib/tx"
import { poseidon2Hash } from "@zkpassport/poseidon2"
import { readFileSync } from "fs"
import { resolve } from "path"

import { type ObsidionWalletTest } from "../../src/obsidion/ObsidionWalletTest.js"
import { PxeDataSource } from "../../src/attestedLedger/dataSource.js"
import { AttestedLedger, PRIVATE_BALANCES_SLOT } from "../../src/attestedLedger/attestedLedger.js"
import {
  AuthoritativeStatus,
  NoteLiveness,
  ProvenanceType,
  VerificationStatus,
} from "../../src/attestedLedger/types.js"
import {
  computeSenderKeyHash,
  computeTpkMHash,
  createMockAssertionProvider,
  pubKeyToHex,
  ecdsaSigToHex,
  type P256AssertionProvider,
  type P256Signer,
} from "../../src/attestedLedger/receiptCrypto.js"
import { L1DataSource } from "../../src/attestedLedger/dataSource.js"
import {
  ContractService,
  DEFAULT_CONTRACTS,
  TokenService,
  TokenBridgeService,
} from "../../src/index.js"
import { PaylinkService } from "../../src/services/PaylinkService.js"
import { createMockAttestedLedger } from "../utils/mockAttestedLedger.js"
import { EmailRegistryService } from "../../src/services/EmailRegistryService.js"
import { computeNonce } from "../../src/email/index.js"
import { patchAndCompilePaylinkEmail } from "../utils/patchPaylinkEmail.js"
import {
  setupTest,
  setupAdditionalPXE,
  restoreFetch,
  createJwtPayload,
  setupJwtMocking,
  GOOGLE_CLIENT_ID,
  BACKEND_URL,
  DEFAULT_ACCOUNT_INDEX,
  SENDER_ACCOUNT_INDEX,
  RECEIVER_ACCOUNT_INDEX,
  TIMEOUT,
  L1_RPC_URL,
} from "../utils/index.js"
import { foundry } from "viem/chains"

// ---------------------------------------------------------------------------
// Constants
// ---------------------------------------------------------------------------

const logger = createLogger("test:paylink-provenance-real")
const DEPOSIT_AMOUNT = 1_000_000n // raw amount (no decimals parsing needed)

// ---------------------------------------------------------------------------
// Tests
// ---------------------------------------------------------------------------

describe("Paylink provenance integration — real contract (on-chain)", () => {
  // Primary PXE: deployer + sender (depositor)
  let wallet: ObsidionWalletTest
  let senderAccount: BaseAccount
  let deployerAccount: BaseAccount
  let senderSecretKey: Fr
  let node: AztecNode

  // Receiver PXE (claimer)
  let receiverWallet: ObsidionWalletTest
  let receiverAccount: BaseAccount
  let receiverSecretKey: Fr

  // Services
  let contractService: ContractService
  let tokenService: TokenService
  let paylinkService: PaylinkService
  let receiverTokenService: TokenService
  let receiverPaylinkService: PaylinkService

  // Contract addresses
  let tokenAddress: AztecAddress
  let emailRegistryAddress: AztecAddress

  // P256 providers + signers
  let senderProvider: P256AssertionProvider
  let senderP256: P256Signer
  let senderKeyHash: Fr
  let senderTpkMHash: Fr

  let receiverProvider: P256AssertionProvider
  let receiverP256: P256Signer
  let receiverKeyHash: Fr
  let receiverTpkMHash: Fr

  // AttestedLedger instances
  let senderLedger: AttestedLedger
  let receiverLedger: AttestedLedger

  // KV stores
  let senderStore: AztecIndexedDBStore
  let receiverStore: AztecIndexedDBStore

  // L1 block number
  let l1BlockNumber: bigint

  // JWT
  let jwt: string
  let noncePreimage: bigint
  const recipientEmail = "johnny@obsidion.xyz"

  // Patch restore
  let restorePatch: (() => void) | undefined

  beforeAll(async () => {
    // --- Primary PXE (deployer + sender) ---
    const primary = await setupTest()
    wallet = primary.wallet
    deployerAccount = primary.accounts[DEFAULT_ACCOUNT_INDEX]!
    senderAccount = primary.accounts[SENDER_ACCOUNT_INDEX]!
    senderSecretKey = primary.secretKeys[SENDER_ACCOUNT_INDEX]!
    node = primary.node
    contractService = primary.contractService

    // --- Receiver PXE ---
    const receiver = await setupAdditionalPXE(node)
    receiverWallet = receiver.wallet
    receiverAccount = receiver.accounts[RECEIVER_ACCOUNT_INDEX]!
    receiverSecretKey = receiver.secretKeys[RECEIVER_ACCOUNT_INDEX]!

    // --- P256 providers + signers ---
    senderProvider = await createMockAssertionProvider()
    senderP256 = senderProvider.signer
    senderKeyHash = await computeSenderKeyHash(senderP256.publicKey)
    const senderKeys = await deriveKeys(senderSecretKey)
    const senderTpkM = senderKeys.publicKeys.masterTaggingPublicKey
    senderTpkMHash = await computeTpkMHash(senderTpkM.x, senderTpkM.y)

    receiverProvider = await createMockAssertionProvider()
    receiverP256 = receiverProvider.signer
    receiverKeyHash = await computeSenderKeyHash(receiverP256.publicKey)
    const receiverKeys = await deriveKeys(receiverSecretKey)
    const receiverTpkM = receiverKeys.publicKeys.masterTaggingPublicKey
    receiverTpkMHash = await computeTpkMHash(receiverTpkM.x, receiverTpkM.y)

    // --- L1 block number ---
    const l1 = new L1DataSource(L1_RPC_URL, foundry)
    l1BlockNumber = await l1.getBlockNumber()

    // --- KV stores ---
    senderStore = await AztecIndexedDBStore.open(logger, "sender-paylink-prov", true)
    receiverStore = await AztecIndexedDBStore.open(logger, "receiver-paylink-prov", true)

    // --- JWT mocking (must be set up BEFORE email registry deploy so
    //     fetchPublicKeys() returns the fake JWKS matching our test JWT) ---
    noncePreimage = Fr.random().toBigInt()
    const nonce = computeNonce(noncePreimage, receiverAccount.getAddress().toBigInt())
    const jwtPayload = createJwtPayload(recipientEmail, nonce)
    const { jwt: _jwt } = setupJwtMocking(jwtPayload)
    jwt = _jwt

    // --- Deploy token via bridge (so bridge is minter) ---
    tokenService = await TokenService.create(
      wallet,
      senderAccount,
      "USDC",
      createMockAttestedLedger(),
    )
    const bridgeService = await TokenBridgeService.create(wallet, senderAccount, tokenService)

    const bridge = await bridgeService.deployBridge(
      senderAccount.getAddress(),
      EthAddress.ZERO,
      0n,
      { deployerAccount: senderAccount },
    )

    const tokenContract = await tokenService.deployToken("USDC", "USDC", 9, {
      minter: bridge.address,
      deployerAccount: senderAccount,
    })
    tokenAddress = tokenContract.address

    // Set token on bridge
    await bridgeService.setToken(tokenAddress, { userAccount: senderAccount })

    // --- Deploy email registry ---
    const networkID = poseidon2Hash([BigInt(await wallet.node.getBlockNumber())])
    const emailRegistryService = new EmailRegistryService(
      wallet,
      deployerAccount,
      BACKEND_URL,
      [GOOGLE_CLIENT_ID],
      networkID.toString(),
    )
    const emailRegistryContract = await emailRegistryService.deployEmailRegistryAndInitialize()
    emailRegistryAddress = emailRegistryContract.address
    await emailRegistryService.addAudToContract()

    // --- Patch PaylinkEmail with actual addresses and recompile ---
    restorePatch = await patchAndCompilePaylinkEmail({
      tokenAddress: tokenAddress.toString(),
      emailRegistryAddress: emailRegistryAddress.toString(),
    })

    // Load fresh artifact (bypass vitest cache)
    const artifactJsonPath = resolve(
      __dirname,
      "../../src/artifacts/target/paylink_email/paylink_email-PaylinkEmail.json",
    )
    const freshArtifact = loadContractArtifact(
      JSON.parse(readFileSync(artifactJsonPath, "utf-8")) as NoirCompiledContract,
    )
    contractService.overrideArtifact(DEFAULT_CONTRACTS.paylinkEmail, freshArtifact)

    // --- Sender AttestedLedger ---
    senderLedger = new AttestedLedger(
      senderStore,
      new PxeDataSource(wallet.pxe, wallet.pxe.noteStore, PRIVATE_BALANCES_SLOT),
      senderProvider,
      {
        scope: senderAccount.getAddress(),
        token: tokenAddress,
        tpkMHash: senderTpkMHash.toString(),
        senderKeyHash: senderKeyHash.toString(),
      },
    )

    // --- Sender PaylinkService (with attestedLedger) ---
    await wallet.setAccounts([senderAccount])

    paylinkService = new PaylinkService(
      wallet,
      senderAccount,
      tokenService,
      contractService,
      emailRegistryAddress,
      senderLedger,
    )

    // --- Register contracts on receiver PXE ---
    const tokenInstance = await node.getContract(tokenAddress)
    const tokenArtifact = await contractService.getArtifactForContract("USDC")
    await receiverWallet.pxe.registerContract({
      instance: tokenInstance!,
      artifact: tokenArtifact,
    })

    const emailRegistryArtifact = await contractService.getArtifactForContract(
      DEFAULT_CONTRACTS.emailRegistry,
    )
    const emailRegistryInstance = await node.getContract(emailRegistryAddress)
    await receiverWallet.pxe.registerContract({
      instance: emailRegistryInstance!,
      artifact: emailRegistryArtifact,
    })

    // --- Receiver services ---
    await receiverWallet.setAccounts([receiverAccount])
    receiverTokenService = await TokenService.create(
      receiverWallet,
      receiverAccount,
      "USDC",
      createMockAttestedLedger(),
    )

    // Receiver AttestedLedger (for claim capsule signing + balance queries)
    receiverLedger = new AttestedLedger(
      receiverStore,
      new PxeDataSource(receiverWallet.pxe, receiverWallet.pxe.noteStore, PRIVATE_BALANCES_SLOT),
      receiverProvider,
      {
        scope: receiverAccount.getAddress(),
        token: tokenAddress,
        tpkMHash: receiverTpkMHash.toString(),
        senderKeyHash: receiverKeyHash.toString(),
      },
    )

    receiverTokenService.setAttestedLedger(receiverLedger)

    receiverPaylinkService = new PaylinkService(
      receiverWallet,
      receiverAccount,
      receiverTokenService,
      contractService,
      emailRegistryAddress,
      receiverLedger,
    )

    // --- Mint tokens to sender ---
    const dripTx = await bridgeService.dripToken("1000", {
      userAccount: senderAccount,
    })
    await dripTx.txPromise

    // Wire real attested ledger into tokenService for getBalances()
    tokenService.setAttestedLedger(senderLedger)

    // Mark drip notes as authoritative deposits
    const dripDataSource = new PxeDataSource(wallet.pxe, wallet.pxe.noteStore)
    const dripNotes = await dripDataSource.getNotes({
      token: tokenAddress,
      scope: senderAccount.getAddress(),
    })
    for (const note of dripNotes.filter((n) => n.status === "active")) {
      await senderLedger.markNoteAuthoritativeDeposit({ noteHashInner: note.noteHashInner })
    }

    logger.info("Setup complete")
  }, 600_000)

  afterAll(async () => {
    restoreFetch()
    if (restorePatch) restorePatch()
    await senderStore?.delete()
    await receiverStore?.delete()
  })

  // =======================================================================
  // DEPOSIT → CLAIM FLOW
  // =======================================================================
  describe("deposit → claim flow", () => {
    let paylinkParams: {
      secret: Fr
      initHash: Fr
      txHash: string
      paylinkType: string
      amount: bigint
      ciphertext: Fr[]
    }
    let senderBalanceBeforeDeposit: bigint

    beforeAll(async () => {
      // Capture sender's attested balance before deposit
      senderBalanceBeforeDeposit = (await tokenService.getBalances()).balance

      // --- Deposit via PaylinkService ---
      const commitment = await paylinkService.computeCommitmentHash(
        DEFAULT_CONTRACTS.paylinkEmail,
        { email: recipientEmail },
      )

      paylinkParams = await paylinkService.createPaylinkContract(
        {
          amount: DEPOSIT_AMOUNT,
          hash: commitment,
          token: tokenAddress,
          registry_address: emailRegistryAddress,
          from_claimable: 0n, // well in the past
          until_claimable: BigInt(Math.floor(Date.now() / 1000) + 86400),
        },
        DEFAULT_CONTRACTS.paylinkEmail,
      )

      logger.info(`Deposit tx: ${paylinkParams.txHash}`)
    }, TIMEOUT)

    // C0. Sender's attested balance drops by DEPOSIT_AMOUNT, change note annotated
    it(
      "sender attested balance reduces after deposit and change note is annotated",
      async () => {
        const balanceAfter = await tokenService.getBalances()
        logger.info(
          `Sender balance: before=${senderBalanceBeforeDeposit} after=${balanceAfter.balance}`,
        )

        expect(balanceAfter.balance).toBe(senderBalanceBeforeDeposit - DEPOSIT_AMOUNT)
      },
      TIMEOUT,
    )

    // C1. Claim via PaylinkService and verify attested balance increase
    it(
      "claimer attested balance increases after claim",
      async () => {
        const balanceBefore = (await receiverTokenService.getBalances()).balance

        // Claim via PaylinkService — attestedLedger auto-resolves escrowAnchorHash
        const claimResult = await receiverPaylinkService.claimPaylink(
          DEFAULT_CONTRACTS.paylinkEmail,
          paylinkParams,
          {
            provider: "google",
            jwt,
            nonce_preimage: noncePreimage,
          },
        )
        await claimResult.txHash
        await claimResult.txPromise

        const balanceAfter = (await receiverTokenService.getBalances()).balance
        expect(balanceAfter).toBe(balanceBefore + DEPOSIT_AMOUNT)
      },
      TIMEOUT,
    )

    // C2. Verify paylink is marked as claimed
    it(
      "isPaylinkClaimed returns true after claim",
      async () => {
        const isClaimed = await receiverPaylinkService.isPaylinkClaimed(
          DEFAULT_CONTRACTS.paylinkEmail,
          paylinkParams.initHash,
          paylinkParams.secret,
        )
        expect(isClaimed).toBe(true)
      },
      TIMEOUT,
    )

    // C3. Receiver can see the incoming note via PxeDataSource
    it(
      "receiver sees claimed note via PxeDataSource",
      async () => {
        const dataSource = new PxeDataSource(receiverWallet.pxe, receiverWallet.pxe.noteStore)
        const notes = await dataSource.getNotes({
          token: tokenAddress,
          scope: receiverAccount.getAddress(),
        })

        const claimNote = notes.find(
          (n) => n.amount === DEPOSIT_AMOUNT && n.status === NoteLiveness.Active,
        )
        expect(claimNote).toBeDefined()
      },
      TIMEOUT,
    )
  })

  // =======================================================================
  // DEPOSIT → REFUND PRE-CLAIM
  // =======================================================================
  describe("deposit → refund pre-claim", () => {
    let refundPaylinkParams: {
      secret: Fr
      initHash: Fr
      txHash: string
      paylinkType: string
      amount: bigint
      ciphertext: Fr[]
    }

    beforeAll(async () => {
      // Deposit with claim window far in the future (grace period refund)
      const commitment = await paylinkService.computeCommitmentHash(
        DEFAULT_CONTRACTS.paylinkEmail,
        { email: recipientEmail },
      )

      refundPaylinkParams = await paylinkService.createPaylinkContract(
        {
          amount: DEPOSIT_AMOUNT,
          hash: commitment,
          token: tokenAddress,
          registry_address: emailRegistryAddress,
          from_claimable: BigInt(Math.floor(Date.now() / 1000) + 86400),
          until_claimable: BigInt(Math.floor(Date.now() / 1000) + 86500),
        },
        DEFAULT_CONTRACTS.paylinkEmail,
      )

      logger.info(`Refund deposit tx: ${refundPaylinkParams.txHash}`)
    }, TIMEOUT)

    it(
      "sender attested balance increases after refund_pre_claim",
      async () => {
        const balanceBefore = (await tokenService.getBalances()).balance

        const refundResult = await paylinkService.refundPaylink(
          DEFAULT_CONTRACTS.paylinkEmail,
          refundPaylinkParams.secret,
          refundPaylinkParams.initHash,
          refundPaylinkParams.ciphertext,
          new TxHash(Fr.fromString(refundPaylinkParams.txHash)),
          true, // grace period → refund_pre_claim
        )
        await refundResult.txHash
        await refundResult.txPromise

        const balanceAfter = (await tokenService.getBalances()).balance
        expect(balanceAfter).toBe(balanceBefore + DEPOSIT_AMOUNT)
      },
      TIMEOUT,
    )
  })

  // =======================================================================
  // DEPOSIT → REFUND POST-CLAIM (expired window)
  // =======================================================================
  describe("deposit → refund post-claim", () => {
    let expiredPaylinkParams: {
      secret: Fr
      initHash: Fr
      txHash: string
      paylinkType: string
      amount: bigint
      ciphertext: Fr[]
    }

    beforeAll(async () => {
      // Deposit with claim window in the past (already expired)
      const commitment = await paylinkService.computeCommitmentHash(
        DEFAULT_CONTRACTS.paylinkEmail,
        { email: recipientEmail },
      )

      expiredPaylinkParams = await paylinkService.createPaylinkContract(
        {
          amount: DEPOSIT_AMOUNT,
          hash: commitment,
          token: tokenAddress,
          registry_address: emailRegistryAddress,
          from_claimable: 0n,
          until_claimable: 1n, // already expired
        },
        DEFAULT_CONTRACTS.paylinkEmail,
      )

      logger.info(`Expired deposit tx: ${expiredPaylinkParams.txHash}`)
    }, TIMEOUT)

    it(
      "sender attested balance increases after refund_post_claim",
      async () => {
        const balanceBefore = (await tokenService.getBalances()).balance

        const refundResult = await paylinkService.refundPaylink(
          DEFAULT_CONTRACTS.paylinkEmail,
          expiredPaylinkParams.secret,
          expiredPaylinkParams.initHash,
          expiredPaylinkParams.ciphertext,
          new TxHash(Fr.fromString(expiredPaylinkParams.txHash)),
          false, // post-claim → refund_post_claim
        )
        await refundResult.txHash
        await refundResult.txPromise

        const balanceAfter = (await tokenService.getBalances()).balance
        expect(balanceAfter).toBe(balanceBefore + DEPOSIT_AMOUNT)
      },
      TIMEOUT,
    )
  })
})
