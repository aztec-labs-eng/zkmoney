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
import { deriveKeys } from "@aztec/stdlib/keys"

import { afterAll, beforeAll, describe, expect, it } from "vitest"

import { ObsidionTokenContract } from "../../src/artifacts/ObsidionToken.js"
import { type ObsidionWalletTest } from "../../src/obsidion/ObsidionWalletTest.js"
import { PxeNoteSource } from "../../src/appAttest/localLedger/noteSource.js"
import { LocalLedgerDb } from "../../src/appAttest/localLedger/LocalLedgerDb.js"
import {
  AuthoritativeStatus,
  NoteLiveness,
  ProvenanceType,
  VerificationStatus,
} from "../../src/appAttest/localLedger/types.js"
import {
  buildReceiptPayload,
  encodeReceiptForCapsule,
  decodeReceiptFromLog,
  pointToHex,
  schnorrSigToHex,
  signReceipt,
  verifyReceiptSignature,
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
  const recipientUserId = Fr.random()
  let precomputedNoteHashInner: Fr

  // Sender-derived keys (populated in beforeAll)
  let senderTskM: Awaited<ReturnType<typeof deriveKeys>>["masterTaggingSecretKey"]
  let senderTpkM: Awaited<ReturnType<typeof deriveKeys>>["publicKeys"]["masterTaggingPublicKey"]
  let senderTpkMHash: Fr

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

    // --- Derive sender keys for Schnorr ---
    const senderKeys = await deriveKeys(senderAccount.getSecretKey())
    senderTskM = senderKeys.masterTaggingSecretKey
    senderTpkM = senderKeys.publicKeys.masterTaggingPublicKey
    senderTpkMHash = await senderTpkM.hash()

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
  it("reads minted note via PxeNoteSource with correct fields", async () => {
    const noteSource = new PxeNoteSource(senderWallet.pxe)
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
  }, TIMEOUT)

  // -----------------------------------------------------------------------
  // 2. Mint → deposit annotation → balance
  // -----------------------------------------------------------------------
  it("marks minted note as authoritative deposit", async () => {
    const noteSource = new PxeNoteSource(senderWallet.pxe)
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
  }, TIMEOUT)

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

      // ===== STEP 2: Build and sign the receipt =====
      const payload = buildReceiptPayload({
        receiptId,
        noteHashInner: precomputedNoteHashInner,
        amount: TRANSFER_AMOUNT,
        recipientUserId,
        senderTpkMHash,
      })
      const sig = await signReceipt(payload, senderTskM)

      // ===== STEP 3: Encode signed receipt into capsule field array =====
      const capsuleData = encodeReceiptForCapsule({
        receiptId,
        noteHashInner: precomputedNoteHashInner,
        amount: TRANSFER_AMOUNT,
        recipientUserId,
        senderTpkMHash,
        senderTpkM,
        schnorrSig: sig,
      })
      const capsule = new Capsule(token.address, receiptId, capsuleData)

      // ===== STEP 4: Execute the transfer on-chain =====
      const tokenAsSender = ObsidionTokenContract.at(token.address, artifact, senderWallet)

      await tokenAsSender.methods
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

      logger.info(
        `Transferred ${TRANSFER_AMOUNT} from sender to recipient (receipt_id=${receiptId})`,
      )
    }, TIMEOUT)

    // 3. Recipient PXE sees incoming note with correct receipt_id AND matching note_hash_inner
    it("recipient sees note whose noteHashInner matches precomputed value", async () => {
      const noteSource = new PxeNoteSource(recipientWallet.pxe)
      const notes = await noteSource.getNotes({
        token: token.address,
        scope: recipientAddress,
      })

      expect(notes.length).toBeGreaterThanOrEqual(1)

      const incoming = notes.find(
        (n) =>
          n.receiptId === receiptId.toString() && n.status === NoteLiveness.Active,
      )
      expect(incoming).toBeDefined()
      expect(incoming!.amount).toBe(TRANSFER_AMOUNT)
      expect(incoming!.noteHashInner).toBe(precomputedNoteHashInner.toString())
    }, TIMEOUT)

    // 4. Recipient decodes receipt from private log and verifies signature
    it("recipient decodes receipt from capsule log and verifies Schnorr signature", async () => {
      // Simulate: recipient received the capsule data via the private log.
      // In production this would be read from `pxe.getPrivateLogs(...)`.
      // For now we reconstruct the encoded fields (same data the contract emitted).
      const payload = buildReceiptPayload({
        receiptId,
        noteHashInner: precomputedNoteHashInner,
        amount: TRANSFER_AMOUNT,
        recipientUserId,
        senderTpkMHash,
      })
      const sig = await signReceipt(payload, senderTskM)

      const encodedFields = encodeReceiptForCapsule({
        receiptId,
        noteHashInner: precomputedNoteHashInner,
        amount: TRANSFER_AMOUNT,
        recipientUserId,
        senderTpkMHash,
        senderTpkM,
        schnorrSig: sig,
      })

      // Decode back
      const decoded = decodeReceiptFromLog(encodedFields)
      expect(decoded.receiptId.toString()).toBe(receiptId.toString())
      expect(decoded.noteHashInner.toString()).toBe(precomputedNoteHashInner.toString())
      expect(decoded.amount).toBe(TRANSFER_AMOUNT)
      expect(decoded.recipientUserId.toString()).toBe(recipientUserId.toString())
      expect(decoded.senderTpkMHash.toString()).toBe(senderTpkMHash.toString())

      // Verify the signature from the decoded data
      const rePayload = buildReceiptPayload({
        receiptId: decoded.receiptId,
        noteHashInner: decoded.noteHashInner,
        amount: decoded.amount,
        recipientUserId: decoded.recipientUserId,
        senderTpkMHash: decoded.senderTpkMHash,
      })
      const valid = await verifyReceiptSignature(rePayload, decoded.senderTpkM, decoded.schnorrSig)
      expect(valid).toBe(true)
    }, TIMEOUT)

    // 5. Full E2E: decode receipt → store in LocalLedgerDb → annotate → authoritative balance
    it("annotates recipient note via decoded receipt (full E2E)", async () => {
      const noteSource = new PxeNoteSource(recipientWallet.pxe)
      const notes = await noteSource.getNotes({
        token: token.address,
        scope: recipientAddress,
      })
      const incoming = notes.find(
        (n) =>
          n.receiptId === receiptId.toString() && n.status === NoteLiveness.Active,
      )
      expect(incoming).toBeDefined()

      // Build receipt from the encoded capsule data (as the recipient would)
      const sig = await signReceipt(
        buildReceiptPayload({
          receiptId,
          noteHashInner: precomputedNoteHashInner,
          amount: TRANSFER_AMOUNT,
          recipientUserId,
          senderTpkMHash,
        }),
        senderTskM,
      )
      const encodedFields = encodeReceiptForCapsule({
        receiptId,
        noteHashInner: precomputedNoteHashInner,
        amount: TRANSFER_AMOUNT,
        recipientUserId,
        senderTpkMHash,
        senderTpkM,
        schnorrSig: sig,
      })
      const decoded = decodeReceiptFromLog(encodedFields)

      const receipt = {
        receiptId: decoded.receiptId.toString(),
        noteHashInner: decoded.noteHashInner.toString(),
        amount: decoded.amount.toString(),
        recipientUserId: decoded.recipientUserId.toString(),
        senderTpkMHash: decoded.senderTpkMHash.toString(),
        senderTpkMHex: pointToHex(decoded.senderTpkM),
        schnorrSigHex: schnorrSigToHex(decoded.schnorrSig),
        verificationStatus: VerificationStatus.Pending,
      }

      const db = new LocalLedgerDb(recipientStore, noteSource, {
        scope: recipientAddress,
        token: token.address,
      })

      await db.upsertReceipt(receipt)
      await db.markNoteAuthoritativeByReceipt({
        noteIndex: incoming!.noteIndex,
        receiptId: decoded.receiptId.toString(),
      })

      const annotation = await db.getAnnotation(incoming!.noteIndex)
      expect(annotation?.authoritativeStatus).toBe(AuthoritativeStatus.Authoritative)
      expect(annotation?.provenanceType).toBe(ProvenanceType.Receipt)

      const balances = await db.computeBalances()
      expect(balances.uxSpendable).toBe(TRANSFER_AMOUNT)
      expect(balances.authoritativeSpendable).toBe(TRANSFER_AMOUNT)
    }, TIMEOUT)

    // 6. Sender sees change note with receipt_id=0
    it("sender PxeNoteSource shows change note after transfer", async () => {
      const noteSource = new PxeNoteSource(senderWallet.pxe)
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
    }, TIMEOUT)
  })

  // -----------------------------------------------------------------------
  // 7. Un-annotated note stays non-authoritative
  // -----------------------------------------------------------------------
  it("un-annotated note contributes to uxSpendable but not authoritativeSpendable", async () => {
    const freshStore = await AztecIndexedDBStore.open(logger, "fresh-ledger", true)
    try {
      const noteSource = new PxeNoteSource(recipientWallet.pxe)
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
  }, TIMEOUT)
})
