import "fake-indexeddb/auto"

import { Fr } from "@aztec/aztec.js/fields"
import { type AccountWithSecretKey } from "@aztec/aztec.js/account"
import { type SponsoredFeePaymentMethod } from "@aztec/aztec.js/fee"
import { loadContractArtifact, type ContractArtifact } from "@aztec/stdlib/abi"
import { type NoirCompiledContract } from "@aztec/stdlib/noir"
import { type AztecAddress } from "@aztec/stdlib/aztec-address"
import { Capsule } from "@aztec/stdlib/tx"
import { createLogger } from "@aztec/foundation/log"
import { AztecIndexedDBStore } from "@aztec/kv-store/indexeddb"
import { afterAll, beforeAll, describe, expect, it } from "vitest"

import { deriveKeys } from "@aztec/stdlib/keys"
import { ObsidionTokenContract } from "../../src/artifacts/ObsidionToken.js"
import { type ObsidionWalletTest } from "../../src/obsidion/ObsidionWalletTest.js"
import { PxeDataSource } from "../../src/appAttest/localLedger/dataSource.js"
import { LocalLedgerDb } from "../../src/appAttest/localLedger/LocalLedgerDb.js"
import {
  AuthoritativeStatus,
  NoteLiveness,
  ProvenanceType,
  VerificationStatus,
} from "../../src/appAttest/localLedger/types.js"
import {
  buildReceiptPayload,
  computeSenderKeyHash,
  computeTpkMHash,
  computeUserId,
  createMockP256Signer,
  encodeReceiptForCapsule,
  pubKeyToHex,
  ecdsaSigToHex,
  signReceipt,
  verifyReceiptSignature,
  type P256Signer,
} from "../../src/appAttest/localLedger/receiptCrypto.js"
import { computeObsidionNoteHashInner } from "../../src/appAttest/localLedger/noteHash.js"
import { setupTest, setupAdditionalPXE } from "../utils/helper.js"
import { TIMEOUT } from "../utils/constants.js"

// ---------------------------------------------------------------------------
// Constants
// ---------------------------------------------------------------------------

const logger = createLogger("test:local-ledger-integration")
const MINT_AMOUNT = 1000n
const TRANSFER_AMOUNT = 300n
const PRIVATE_BALANCES_SLOT = new Fr(7n)

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

async function loadObsidionTokenArtifact(): Promise<ContractArtifact> {
  const artifactJson = await import(
    "../../src/artifacts/target/obsidion_token/obsidion_token-ObsidionToken.json"
  )
  return loadContractArtifact(artifactJson as unknown as NoirCompiledContract)
}

// ---------------------------------------------------------------------------
// Tests
// ---------------------------------------------------------------------------

describe("LocalLedgerDb integration (on-chain)", () => {
  // Sender PXE (primary)
  let senderWallet: ObsidionWalletTest
  let senderAccount: AccountWithSecretKey
  let senderAddress: AztecAddress
  let senderFee: SponsoredFeePaymentMethod

  // Recipient PXE (secondary)
  let recipientWallet: ObsidionWalletTest
  let recipientAccount: AccountWithSecretKey
  let recipientAddress: AztecAddress

  // Contract
  let artifact: ContractArtifact
  let token: ObsidionTokenContract

  // KV stores
  let senderStore: AztecIndexedDBStore
  let recipientStore: AztecIndexedDBStore

  // Transfer state shared across nested tests
  const receiptId = Fr.random()
  const noteRandomness = Fr.random()
  let recipientUserId: Fr
  let precomputedNoteHashInner: Fr
  let transferBlockNumber: number
  let originalSigHex: string

  // P256 mock signers (populated in beforeAll)
  let p256Signer: P256Signer
  let senderKeyHash: Fr
  let senderTpkMHash: Fr

  // Recipient identity (populated in beforeAll)
  let recipientTpkMHash: Fr
  let recipientKeyHash: Fr

  beforeAll(async () => {
    // --- Sender PXE ---
    const primary = await setupTest(false)
    senderWallet = primary.wallet
    senderAccount = primary.accounts[0]
    senderAddress = senderAccount.getAddress()
    senderFee = primary.sponsoredFeePaymentMethod

    // --- Recipient PXE (shares same node, separate note DB) ---
    const secondary = await setupAdditionalPXE(primary.node, false)
    recipientWallet = secondary.wallet
    recipientAccount = secondary.accounts[1]
    recipientAddress = recipientAccount.getAddress()

    // --- Create P256 mock signer for receipt signing ---
    p256Signer = await createMockP256Signer()
    senderKeyHash = await computeSenderKeyHash(p256Signer.publicKey)

    // --- Derive sender's Aztec tpkM hash from real account keys ---
    const senderKeys = await deriveKeys(senderAccount.getSecretKey())
    const tpkM = senderKeys.publicKeys.masterTaggingPublicKey
    senderTpkMHash = await computeTpkMHash(tpkM.x, tpkM.y)

    // --- Derive recipient's userId from their Aztec keys + mock P256 key ---
    const recipientKeys = await deriveKeys(recipientAccount.getSecretKey())
    const recipientTpkM = recipientKeys.publicKeys.masterTaggingPublicKey
    recipientTpkMHash = await computeTpkMHash(recipientTpkM.x, recipientTpkM.y)
    const recipientP256 = await createMockP256Signer()
    recipientKeyHash = await computeSenderKeyHash(recipientP256.publicKey)
    recipientUserId = await computeUserId(recipientTpkMHash, recipientKeyHash)

    // --- Deploy ObsidionToken ---
    artifact = await loadObsidionTokenArtifact()

    const deployment = ObsidionTokenContract.deploy(
      senderWallet,
      artifact,
      "ObsidionTest",
      "OBT",
      9,
      senderAddress,
    )
    token = await deployment
      .send({ from: senderAddress, fee: { paymentMethod: senderFee } })
      .deployed()
    const tokenInstance = await deployment.getInstance()

    logger.info(`ObsidionToken deployed at ${token.address}`)

    // Register contract on recipient PXE so it can decode notes
    await recipientWallet.pxe.registerContract({
      instance: tokenInstance,
      artifact,
    })

    // --- Mint to sender (private) ---
    await token.methods
      .mint_to_private(senderAddress, MINT_AMOUNT, 0)
      .send({ from: senderAddress, fee: { paymentMethod: senderFee } })
      .wait()

    logger.info(`Minted ${MINT_AMOUNT} to sender (private)`)

    // --- KV stores for ledger DBs ---
    senderStore = await AztecIndexedDBStore.open(logger, "sender-ledger", true)
    recipientStore = await AztecIndexedDBStore.open(logger, "recipient-ledger", true)
  }, TIMEOUT)

  afterAll(async () => {
    await senderStore?.delete()
    await recipientStore?.delete()
  })

  // -----------------------------------------------------------------------
  // 1. PxeNoteSource decodes minted note correctly
  // -----------------------------------------------------------------------
  it(
    "reads minted note via PxeDataSource with correct fields",
    async () => {
      const noteSource = new PxeDataSource(senderWallet.pxe)
      const notes = await noteSource.getNotes({
        token: token.address,
        scope: senderAddress,
      })

      expect(notes.length).toBeGreaterThanOrEqual(1)

      const mintNote = notes.find(
        (n) => n.amount === MINT_AMOUNT && n.status === NoteLiveness.Active,
      )
      expect(mintNote).toBeDefined()
      expect(mintNote!.receiptId).toBe(Fr.ZERO.toString())
      expect(mintNote!.noteIndex).toBeTypeOf("bigint")
      expect(mintNote!.noteHashInner).toBeTruthy()
      expect(mintNote!.l2BlockNumber).toBeGreaterThan(0)
    },
    TIMEOUT,
  )

  // -----------------------------------------------------------------------
  // 2. Mint → deposit annotation → balance
  // -----------------------------------------------------------------------
  it(
    "marks minted note as authoritative deposit",
    async () => {
      const noteSource = new PxeDataSource(senderWallet.pxe)
      const db = new LocalLedgerDb(senderStore, noteSource, {
        scope: senderAddress,
        token: token.address,
      })

      const notes = await noteSource.getNotes({
        token: token.address,
        scope: senderAddress,
      })
      const mintNote = notes.find(
        (n) => n.amount === MINT_AMOUNT && n.status === NoteLiveness.Active,
      )
      expect(mintNote).toBeDefined()

      await db.markNoteAuthoritativeDeposit({ noteIndex: mintNote!.noteIndex })

      const annotation = await db.getAnnotation(mintNote!.noteIndex)
      expect(annotation?.authoritativeStatus).toBe(AuthoritativeStatus.Authoritative)
      expect(annotation?.provenanceType).toBe(ProvenanceType.Deposit)

      const balances = await db.computeBalances()
      expect(balances.uxSpendable).toBe(MINT_AMOUNT)
      expect(balances.authoritativeSpendable).toBe(MINT_AMOUNT)
    },
    TIMEOUT,
  )

  // -----------------------------------------------------------------------
  // 3–5. E2E transfer flow with precomputed note hash and signed receipt
  // -----------------------------------------------------------------------
  describe("after private-to-private transfer (E2E receipt flow)", () => {
    beforeAll(async () => {
      // ===== STEP 1: Precompute note_hash_inner =====
      // The sender knows: amount, receiptId, recipient (owner), storage_slot, randomness
      // and can precompute the exact inner note hash before sending the transaction.
      precomputedNoteHashInner = await computeObsidionNoteHashInner({
        amount: TRANSFER_AMOUNT,
        receiptId,
        owner: recipientAddress,
        storageSlot: PRIVATE_BALANCES_SLOT,
        randomness: noteRandomness,
      })

      logger.info(`Precomputed note_hash_inner: ${precomputedNoteHashInner}`)

      // ===== STEP 2: Build and sign the receipt (ECDSA P256) =====
      const payload = buildReceiptPayload({
        receiptId,
        noteHashInner: precomputedNoteHashInner,
        amount: TRANSFER_AMOUNT,
        recipientUserId,
        senderTpkMHash,
        senderKeyHash,
      })
      const sig = await signReceipt(payload, p256Signer.privateKey)

      originalSigHex = ecdsaSigToHex(sig)

      // ===== STEP 3: Encode signed receipt into capsule field array =====
      const capsuleData = encodeReceiptForCapsule({
        receiptId,
        noteHashInner: precomputedNoteHashInner,
        amount: TRANSFER_AMOUNT,
        recipientUserId,
        senderTpkMHash,
        senderPubKey: p256Signer.publicKey,
        ecdsaSig: sig,
      })
      const capsule = new Capsule(token.address, receiptId, capsuleData)

      // ===== STEP 4: Execute the transfer on-chain =====
      const tokenAsSender = ObsidionTokenContract.at(token.address, artifact, senderWallet)

      const transferReceipt = await tokenAsSender.methods
        .transfer_private_to_private(
          senderAddress,
          recipientAddress,
          TRANSFER_AMOUNT,
          receiptId,
          noteRandomness,
          0,
        )
        .send({
          from: senderAddress,
          fee: { paymentMethod: senderFee },
          capsules: [capsule],
        })
        .wait()

      transferBlockNumber = transferReceipt.blockNumber!
      logger.info(
        `Transferred ${TRANSFER_AMOUNT} from sender to recipient (receipt_id=${receiptId}) at block ${transferBlockNumber}`,
      )
    }, TIMEOUT)

    // 3. Recipient PXE sees incoming note with correct receipt_id AND matching note_hash_inner
    it(
      "recipient sees note whose noteHashInner matches precomputed value",
      async () => {
        const noteSource = new PxeDataSource(recipientWallet.pxe)
        const notes = await noteSource.getNotes({
          token: token.address,
          scope: recipientAddress,
        })

        expect(notes.length).toBeGreaterThanOrEqual(1)

        const incoming = notes.find(
          (n) => n.receiptId === receiptId.toString() && n.status === NoteLiveness.Active,
        )
        expect(incoming).toBeDefined()
        expect(incoming!.amount).toBe(TRANSFER_AMOUNT)
        expect(incoming!.noteHashInner).toBe(precomputedNoteHashInner.toString())
      },
      TIMEOUT,
    )

    // 4. Recipient PXE discovers + decrypts the encrypted receipt event, then verifies P256 ECDSA signature
    it(
      "recipient fetches encrypted receipt event via PxeDataSource and verifies signature",
      async () => {
        const dataSource = new PxeDataSource(recipientWallet.pxe)
        const decoded = await dataSource.getReceiptEvent({
          receiptId,
          contractAddress: token.address,
          fromBlock: transferBlockNumber,
          toBlock: transferBlockNumber + 1,
          scopes: [recipientAddress],
        })

        expect(decoded).toBeDefined()
        expect(decoded!.receiptId.toString()).toBe(receiptId.toString())
        expect(decoded!.noteHashInner.toString()).toBe(precomputedNoteHashInner.toString())
        expect(decoded!.amount).toBe(TRANSFER_AMOUNT)
        expect(decoded!.recipientUserId.toString()).toBe(recipientUserId.toString())

        // Verify sender_tpk_m_hash round-trips correctly
        expect(decoded!.senderTpkMHash.toString()).toBe(senderTpkMHash.toString())

        const decodedKeyHash = await computeSenderKeyHash(decoded!.senderPubKey)
        expect(decodedKeyHash.toString()).toBe(senderKeyHash.toString())

        // Derive sender's userId and verify (in prod, enrollment check via L1 portal)
        const senderUserId = await computeUserId(decoded!.senderTpkMHash, decodedKeyHash)
        logger.info(`derived sender user_id: ${senderUserId}`)

        // Verify the recipient's userId in the receipt matches our own derived identity
        const myUserId = await computeUserId(recipientTpkMHash, recipientKeyHash)
        expect(decoded!.recipientUserId.toString()).toBe(myUserId.toString())

        const decodedSigHex = ecdsaSigToHex(decoded!.ecdsaSig)
        logger.info(`original sig hex: ${originalSigHex}`)
        logger.info(`decoded  sig hex: ${decodedSigHex}`)
        logger.info(`sig match: ${originalSigHex === decodedSigHex}`)

        const rePayload = buildReceiptPayload({
          receiptId: decoded!.receiptId,
          noteHashInner: decoded!.noteHashInner,
          amount: decoded!.amount,
          recipientUserId: decoded!.recipientUserId,
          senderTpkMHash: decoded!.senderTpkMHash,
          senderKeyHash: decodedKeyHash,
        })
        const valid = await verifyReceiptSignature(
          rePayload,
          decoded!.senderPubKey,
          decoded!.ecdsaSig,
        )
        expect(valid).toBe(true)
      },
      TIMEOUT,
    )

    // 5. Full E2E: fetch encrypted receipt event → store in LocalLedgerDb → annotate → authoritative balance
    it(
      "annotates recipient note via PxeDataSource-fetched encrypted receipt event (full E2E)",
      async () => {
        const dataSource = new PxeDataSource(recipientWallet.pxe)
        const notes = await dataSource.getNotes({
          token: token.address,
          scope: recipientAddress,
        })
        const incoming = notes.find(
          (n) => n.receiptId === receiptId.toString() && n.status === NoteLiveness.Active,
        )
        expect(incoming).toBeDefined()

        const decoded = await dataSource.getReceiptEvent({
          receiptId,
          contractAddress: token.address,
          fromBlock: transferBlockNumber,
          toBlock: transferBlockNumber + 1,
          scopes: [recipientAddress],
        })
        expect(decoded).toBeDefined()

        const receipt = {
          receiptId: decoded!.receiptId.toString(),
          noteHashInner: decoded!.noteHashInner.toString(),
          amount: decoded!.amount.toString(),
          recipientUserId: decoded!.recipientUserId.toString(),
          senderTpkMHash: decoded!.senderTpkMHash.toString(),
          senderKeyHash: (await computeSenderKeyHash(decoded!.senderPubKey)).toString(),
          senderPubKeyHex: pubKeyToHex(decoded!.senderPubKey),
          ecdsaSigHex: ecdsaSigToHex(decoded!.ecdsaSig),
          verificationStatus: VerificationStatus.Pending,
        }

        const db = new LocalLedgerDb(recipientStore, dataSource, {
          scope: recipientAddress,
          token: token.address,
        })

        await db.upsertReceipt(receipt)
        await db.markNoteAuthoritativeByReceipt({
          noteIndex: incoming!.noteIndex,
          receiptId: decoded!.receiptId.toString(),
        })

        const annotation = await db.getAnnotation(incoming!.noteIndex)
        expect(annotation?.authoritativeStatus).toBe(AuthoritativeStatus.Authoritative)
        expect(annotation?.provenanceType).toBe(ProvenanceType.Receipt)

        const balances = await db.computeBalances()
        expect(balances.uxSpendable).toBe(TRANSFER_AMOUNT)
        expect(balances.authoritativeSpendable).toBe(TRANSFER_AMOUNT)
      },
      TIMEOUT,
    )

    // 6. Sender sees change note with receipt_id=0
    it(
      "sender PxeDataSource shows change note after transfer",
      async () => {
        const noteSource = new PxeDataSource(senderWallet.pxe)
        const notes = await noteSource.getNotes({
          token: token.address,
          scope: senderAddress,
        })

        const activeNotes = notes.filter((n) => n.status === NoteLiveness.Active)
        const changeNote = activeNotes.find(
          (n) => n.receiptId === Fr.ZERO.toString() && n.amount === MINT_AMOUNT - TRANSFER_AMOUNT,
        )
        expect(changeNote).toBeDefined()

        const db = new LocalLedgerDb(senderStore, noteSource, {
          scope: senderAddress,
          token: token.address,
        })
        await db.markNoteChangeNote({ noteIndex: changeNote!.noteIndex })

        const annotation = await db.getAnnotation(changeNote!.noteIndex)
        expect(annotation?.authoritativeStatus).toBe(AuthoritativeStatus.Authoritative)
        expect(annotation?.provenanceType).toBe(ProvenanceType.ChangeDerived)
      },
      TIMEOUT,
    )
  })

  // -----------------------------------------------------------------------
  // 7. Un-annotated note stays non-authoritative
  // -----------------------------------------------------------------------
  it(
    "un-annotated note contributes to uxSpendable but not authoritativeSpendable",
    async () => {
      const freshStore = await AztecIndexedDBStore.open(logger, "fresh-ledger", true)
      try {
        const noteSource = new PxeDataSource(recipientWallet.pxe)
        const db = new LocalLedgerDb(freshStore, noteSource, {
          scope: recipientAddress,
          token: token.address,
        })

        const balances = await db.computeBalances()
        expect(balances.uxSpendable).toBeGreaterThan(0n)
        expect(balances.authoritativeSpendable).toBe(0n)
      } finally {
        await freshStore.delete()
      }
    },
    TIMEOUT,
  )
})
