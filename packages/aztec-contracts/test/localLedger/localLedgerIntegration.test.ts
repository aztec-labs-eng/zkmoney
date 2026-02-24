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
  type NoteFacts,
} from "../../src/appAttest/localLedger/types.js"
import {
  buildReceiptPayload,
  buildSenderChangePayload,
  computeSenderKeyHash,
  computeTpkMHash,
  computeUserId,
  createMockP256Signer,
  encodeReceiptForCapsule,
  encodeSenderChangeForCapsule,
  pubKeyToHex,
  ecdsaSigToHex,
  signReceipt,
  verifyReceiptSignature,
  type P256Signer,
  type DecodedReceiptEvent,
  type DecodedSenderChangeEvent,
} from "../../src/appAttest/localLedger/receiptCrypto.js"
import { computeUintNoteHashInner } from "../../src/appAttest/localLedger/noteHash.js"
import { setupTest, setupAdditionalPXE } from "../utils/helper.js"
import { TIMEOUT, L1_RPC_URL } from "../utils/constants.js"
import { createPublicClient, http } from "viem"
import { foundry } from "viem/chains"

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
  const noteRandomness = Fr.random()
  let recipientUserId: Fr
  let precomputedNoteHashInner: Fr
  let precomputedChangeNoteHashInner: Fr
  let transferBlockNumber: number
  let originalSigHex: string
  let senderInputNoteHashes: string[]
  let l1BlockNumber: bigint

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
      .mint_to_private(senderAddress, MINT_AMOUNT)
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

      const annotation = await db.getAnnotation(mintNote!.noteHashInner)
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
      // The sender knows: amount, recipient (owner), storage_slot, randomness
      // and can precompute the exact inner note hash before sending the transaction.
      precomputedNoteHashInner = await computeUintNoteHashInner({
        amount: TRANSFER_AMOUNT,
        owner: recipientAddress,
        storageSlot: PRIVATE_BALANCES_SLOT,
        randomness: noteRandomness,
      })

      logger.info(`Precomputed note_hash_inner: ${precomputedNoteHashInner}`)

      // ===== STEP 1a: Precompute change note hash (shared randomness) =====
      precomputedChangeNoteHashInner = await computeUintNoteHashInner({
        amount: MINT_AMOUNT - TRANSFER_AMOUNT,
        owner: senderAddress,
        storageSlot: PRIVATE_BALANCES_SLOT,
        randomness: noteRandomness,
      })
      logger.info(`Precomputed change_note_hash_inner: ${precomputedChangeNoteHashInner}`)

      // ===== STEP 1b: Fetch L1 block number =====
      const l1Client = createPublicClient({ chain: foundry, transport: http(L1_RPC_URL) })
      l1BlockNumber = await l1Client.getBlockNumber()
      logger.info(`L1 block number at send time: ${l1BlockNumber}`)

      // ===== STEP 2: Build and sign the receipt (ECDSA P256) =====
      const payload = buildReceiptPayload({
        noteHashInner: precomputedNoteHashInner,
        amount: TRANSFER_AMOUNT,
        recipientUserId,
        senderTpkMHash,
        senderKeyHash,
        l1BlockNumber,
      })
      const sig = await signReceipt(payload, p256Signer.privateKey)

      originalSigHex = ecdsaSigToHex(sig)

      // ===== STEP 3: Encode signed receipt into capsule field array =====
      const capsuleData = encodeReceiptForCapsule({
        noteHashInner: precomputedNoteHashInner,
        amount: TRANSFER_AMOUNT,
        recipientUserId,
        senderTpkMHash,
        l1BlockNumber,
        senderPubKey: p256Signer.publicKey,
        ecdsaSig: sig,
      })
      const receiptCapsule = new Capsule(token.address, noteRandomness, capsuleData)

      // ===== STEP 3b: Build + sign sender-change event (second signature) =====
      const senderChangePayload = buildSenderChangePayload({
        recipientNoteHashInner: precomputedNoteHashInner,
        transferAmount: TRANSFER_AMOUNT,
        noteRandomness,
        senderTpkMHash,
        senderKeyHash,
        l1BlockNumber,
      })
      const senderChangeSig = await signReceipt(senderChangePayload, p256Signer.privateKey)

      const senderChangeCapsuleData = encodeSenderChangeForCapsule({
        recipientNoteHashInner: precomputedNoteHashInner,
        transferAmount: TRANSFER_AMOUNT,
        noteRandomness,
        senderTpkMHash,
        l1BlockNumber,
        senderPubKey: p256Signer.publicKey,
        ecdsaSig: senderChangeSig,
      })
      const kSender = noteRandomness.add(new Fr(1n))
      const senderChangeCapsule = new Capsule(token.address, kSender, senderChangeCapsuleData)

      // ===== STEP 3c: Record sender's input notes for change note verification =====
      const preSenderNotes = new PxeDataSource(senderWallet.pxe)
      const senderNotes = await preSenderNotes.getNotes({
        token: token.address,
        scope: senderAddress,
      })
      const activeInputs = senderNotes.filter(
        (n) => n.status === NoteLiveness.Active,
      )
      senderInputNoteHashes = activeInputs.map((n) => n.noteHashInner)

      // ===== STEP 4: Execute the transfer on-chain =====
      const tokenAsSender = ObsidionTokenContract.at(token.address, artifact, senderWallet)

      const transferReceipt = await tokenAsSender.methods
        .transfer_private_to_private(
          senderAddress,
          recipientAddress,
          TRANSFER_AMOUNT,
          noteRandomness,
          0,
        )
        .send({
          from: senderAddress,
          fee: { paymentMethod: senderFee },
          capsules: [receiptCapsule, senderChangeCapsule],
        })
        .wait()

      transferBlockNumber = transferReceipt.blockNumber!
      logger.info(
        `Transferred ${TRANSFER_AMOUNT} from sender to recipient at block ${transferBlockNumber}`,
      )
    }, TIMEOUT)

    // 3. Recipient PXE sees incoming note whose noteHashInner matches precomputed value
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
          (n) => n.noteHashInner === precomputedNoteHashInner.toString() && n.status === NoteLiveness.Active,
        )
        expect(incoming).toBeDefined()
        expect(incoming!.amount).toBe(TRANSFER_AMOUNT)
      },
      TIMEOUT,
    )

    // 4. Recipient PXE discovers + decrypts the encrypted receipt event, then verifies P256 ECDSA signature
    it(
      "recipient fetches encrypted receipt event via PxeDataSource and verifies signature",
      async () => {
        const dataSource = new PxeDataSource(recipientWallet.pxe)
        const decoded = await dataSource.getReceiptEvent({
          noteHashInner: precomputedNoteHashInner,
          contractAddress: token.address,
          fromBlock: transferBlockNumber,
          toBlock: transferBlockNumber + 1,
          scopes: [recipientAddress],
        })

        expect(decoded).toBeDefined()
        expect(decoded!.noteHashInner.toString()).toBe(precomputedNoteHashInner.toString())
        expect(decoded!.amount).toBe(TRANSFER_AMOUNT)
        expect(decoded!.recipientUserId.toString()).toBe(recipientUserId.toString())

        // Verify sender_tpk_m_hash and l1BlockNumber round-trip correctly
        expect(decoded!.senderTpkMHash.toString()).toBe(senderTpkMHash.toString())
        expect(decoded!.l1BlockNumber).toBe(l1BlockNumber)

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
          noteHashInner: decoded!.noteHashInner,
          amount: decoded!.amount,
          recipientUserId: decoded!.recipientUserId,
          senderTpkMHash: decoded!.senderTpkMHash,
          senderKeyHash: decodedKeyHash,
          l1BlockNumber: decoded!.l1BlockNumber,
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
          (n) => n.noteHashInner === precomputedNoteHashInner.toString() && n.status === NoteLiveness.Active,
        )
        expect(incoming).toBeDefined()

        const decoded = await dataSource.getReceiptEvent({
          noteHashInner: precomputedNoteHashInner,
          contractAddress: token.address,
          fromBlock: transferBlockNumber,
          toBlock: transferBlockNumber + 1,
          scopes: [recipientAddress],
        })
        expect(decoded).toBeDefined()

        const receipt = {
          noteHashInner: decoded!.noteHashInner.toString(),
          amount: decoded!.amount.toString(),
          recipientUserId: decoded!.recipientUserId.toString(),
          senderTpkMHash: decoded!.senderTpkMHash.toString(),
          senderKeyHash: (await computeSenderKeyHash(decoded!.senderPubKey)).toString(),
          senderPubKeyHex: pubKeyToHex(decoded!.senderPubKey),
          ecdsaSigHex: ecdsaSigToHex(decoded!.ecdsaSig),
          l1BlockNumber: decoded!.l1BlockNumber.toString(),
          verificationStatus: VerificationStatus.Pending,
        }

        const db = new LocalLedgerDb(recipientStore, dataSource, {
          scope: recipientAddress,
          token: token.address,
        })

        await db.upsertReceipt(receipt)
        await db.markNoteAuthoritativeByReceipt({
          noteIndex: incoming!.noteIndex,
        })

        const annotation = await db.getAnnotation(incoming!.noteHashInner)
        expect(annotation?.authoritativeStatus).toBe(AuthoritativeStatus.Authoritative)
        expect(annotation?.provenanceType).toBe(ProvenanceType.Receipt)

        const balances = await db.computeBalances()
        expect(balances.uxSpendable).toBe(TRANSFER_AMOUNT)
        expect(balances.authoritativeSpendable).toBe(TRANSFER_AMOUNT)
      },
      TIMEOUT,
    )

    // 6. Sender fetches SenderChangeEvent, verifies, and annotates change note
    it(
      "sender verifies change note via SenderChangeEvent (txHash + noteRandomness linkage)",
      async () => {
        const noteSource = new PxeDataSource(senderWallet.pxe)
        const notes = await noteSource.getNotes({
          token: token.address,
          scope: senderAddress,
        })

        const activeNotes = notes.filter((n) => n.status === NoteLiveness.Active)
        const changeNote = activeNotes.find(
          (n) => n.amount === MINT_AMOUNT - TRANSFER_AMOUNT,
        )
        expect(changeNote).toBeDefined()

        expect(changeNote!.noteHashInner).toBe(precomputedChangeNoteHashInner.toString())

        // Fetch sender-change event from chain
        const senderEvents = await noteSource.getSenderChangeEvents({
          contractAddress: token.address,
          fromBlock: transferBlockNumber,
          toBlock: transferBlockNumber + 1,
          scopes: [senderAddress],
        })
        expect(senderEvents.length).toBeGreaterThanOrEqual(1)

        const senderEvent = senderEvents[0]!
        expect(senderEvent.decoded.noteRandomness.toString()).toBe(noteRandomness.toString())
        expect(senderEvent.decoded.transferAmount).toBe(TRANSFER_AMOUNT)

        // Verify signature
        const decodedKeyHash = await computeSenderKeyHash(senderEvent.decoded.senderPubKey)
        const payload = buildSenderChangePayload({
          recipientNoteHashInner: senderEvent.decoded.recipientNoteHashInner,
          transferAmount: senderEvent.decoded.transferAmount,
          noteRandomness: senderEvent.decoded.noteRandomness,
          senderTpkMHash: senderEvent.decoded.senderTpkMHash,
          senderKeyHash: decodedKeyHash,
          l1BlockNumber: senderEvent.decoded.l1BlockNumber,
        })
        const sigValid = await verifyReceiptSignature(
          payload,
          senderEvent.decoded.senderPubKey,
          senderEvent.decoded.ecdsaSig,
        )
        expect(sigValid).toBe(true)

        // Annotate via LocalLedgerDb
        const db = new LocalLedgerDb(senderStore, noteSource, {
          scope: senderAddress,
          token: token.address,
        })

        const matched = await db.markChangeNoteAuthoritativeBySenderChangeEvent({
          decoded: senderEvent.decoded,
          meta: { txHash: senderEvent.meta.txHash },
        })
        expect(matched).toBeDefined()
        expect(matched!.noteHashInner).toBe(changeNote!.noteHashInner)

        const annotation = await db.getAnnotation(changeNote!.noteHashInner)
        expect(annotation?.authoritativeStatus).toBe(AuthoritativeStatus.Authoritative)
        expect(annotation?.provenanceType).toBe(ProvenanceType.ChangeDerived)
      },
      TIMEOUT,
    )

    // =====================================================================
    // Failure cases — real on-chain data, tampered or misconfigured receipts
    // =====================================================================
    describe("failure cases", () => {
      let failDataSource: PxeDataSource
      let incomingNote: NoteFacts
      let decoded: DecodedReceiptEvent

      beforeAll(async () => {
        failDataSource = new PxeDataSource(recipientWallet.pxe)
        const notes = await failDataSource.getNotes({
          token: token.address,
          scope: recipientAddress,
        })
        const found = notes.find(
          (n) => n.noteHashInner === precomputedNoteHashInner.toString() && n.status === NoteLiveness.Active,
        )
        expect(found).toBeDefined()
        incomingNote = found!

        const evt = await failDataSource.getReceiptEvent({
          noteHashInner: precomputedNoteHashInner,
          contractAddress: token.address,
          fromBlock: transferBlockNumber,
          toBlock: transferBlockNumber + 1,
          scopes: [recipientAddress],
        })
        expect(evt).toBeDefined()
        decoded = evt!
      }, TIMEOUT)

      // -----------------------------------------------------------------
      // F1. Wrong P256 signer key → ECDSA verification failure
      // -----------------------------------------------------------------
      it(
        "rejects receipt signed with wrong P256 key",
        async () => {
          const failStore = await AztecIndexedDBStore.open(logger, "fail-wrong-key", true)
          try {
            const wrongSigner = await createMockP256Signer()
            const wrongKeyHash = await computeSenderKeyHash(wrongSigner.publicKey)

            const receipt = {
              noteHashInner: decoded.noteHashInner.toString(),
              amount: decoded.amount.toString(),
              recipientUserId: decoded.recipientUserId.toString(),
              senderTpkMHash: decoded.senderTpkMHash.toString(),
              senderKeyHash: wrongKeyHash.toString(),
              senderPubKeyHex: pubKeyToHex(wrongSigner.publicKey),
              ecdsaSigHex: ecdsaSigToHex(decoded.ecdsaSig),
              l1BlockNumber: decoded.l1BlockNumber.toString(),
              verificationStatus: VerificationStatus.Pending,
            }

            const db = new LocalLedgerDb(failStore, failDataSource, {
              scope: recipientAddress,
              token: token.address,
            })
            await db.upsertReceipt(receipt)

            await expect(
              db.markNoteAuthoritativeByReceipt({
                noteIndex: incomingNote.noteIndex,
              }),
            ).rejects.toThrow("ECDSA P256 signature verification failed")
          } finally {
            await failStore.delete()
          }
        },
        TIMEOUT,
      )

      // -----------------------------------------------------------------
      // F2. Tampered amount → amount binding rejection
      // -----------------------------------------------------------------
      it(
        "rejects receipt when amount differs from on-chain note",
        async () => {
          const failStore = await AztecIndexedDBStore.open(logger, "fail-amount", true)
          try {
            const receipt = {
              noteHashInner: decoded.noteHashInner.toString(),
              amount: "999999",
              recipientUserId: decoded.recipientUserId.toString(),
              senderTpkMHash: decoded.senderTpkMHash.toString(),
              senderKeyHash: (await computeSenderKeyHash(decoded.senderPubKey)).toString(),
              senderPubKeyHex: pubKeyToHex(decoded.senderPubKey),
              ecdsaSigHex: ecdsaSigToHex(decoded.ecdsaSig),
              l1BlockNumber: decoded.l1BlockNumber.toString(),
              verificationStatus: VerificationStatus.Pending,
            }

            const db = new LocalLedgerDb(failStore, failDataSource, {
              scope: recipientAddress,
              token: token.address,
            })
            await db.upsertReceipt(receipt)

            await expect(
              db.markNoteAuthoritativeByReceipt({
                noteIndex: incomingNote.noteIndex,
              }),
            ).rejects.toThrow("Amount mismatch")
          } finally {
            await failStore.delete()
          }
        },
        TIMEOUT,
      )

      // -----------------------------------------------------------------
      // F3. Receipt stored under wrong noteHashInner → "Receipt not found"
      // -----------------------------------------------------------------
      it(
        "rejects when receipt is stored under a different noteHashInner",
        async () => {
          const failStore = await AztecIndexedDBStore.open(logger, "fail-hash", true)
          try {
            const receipt = {
              noteHashInner: Fr.random().toString(),
              amount: decoded.amount.toString(),
              recipientUserId: decoded.recipientUserId.toString(),
              senderTpkMHash: decoded.senderTpkMHash.toString(),
              senderKeyHash: (await computeSenderKeyHash(decoded.senderPubKey)).toString(),
              senderPubKeyHex: pubKeyToHex(decoded.senderPubKey),
              ecdsaSigHex: ecdsaSigToHex(decoded.ecdsaSig),
              l1BlockNumber: decoded.l1BlockNumber.toString(),
              verificationStatus: VerificationStatus.Pending,
            }

            const db = new LocalLedgerDb(failStore, failDataSource, {
              scope: recipientAddress,
              token: token.address,
            })
            await db.upsertReceipt(receipt)

            await expect(
              db.markNoteAuthoritativeByReceipt({
                noteIndex: incomingNote.noteIndex,
              }),
            ).rejects.toThrow("Receipt not found")
          } finally {
            await failStore.delete()
          }
        },
        TIMEOUT,
      )

      // -----------------------------------------------------------------
      // F4. recipientUserId mismatch → identity check rejection
      // -----------------------------------------------------------------
      it(
        "rejects receipt targeting a different recipientUserId",
        async () => {
          const failStore = await AztecIndexedDBStore.open(logger, "fail-userid", true)
          try {
            const receipt = {
              noteHashInner: decoded.noteHashInner.toString(),
              amount: decoded.amount.toString(),
              recipientUserId: decoded.recipientUserId.toString(),
              senderTpkMHash: decoded.senderTpkMHash.toString(),
              senderKeyHash: (await computeSenderKeyHash(decoded.senderPubKey)).toString(),
              senderPubKeyHex: pubKeyToHex(decoded.senderPubKey),
              ecdsaSigHex: ecdsaSigToHex(decoded.ecdsaSig),
              l1BlockNumber: decoded.l1BlockNumber.toString(),
              verificationStatus: VerificationStatus.Pending,
            }

            const wrongUserId = Fr.random()
            const db = new LocalLedgerDb(failStore, failDataSource, {
              scope: recipientAddress,
              token: token.address,
              recipientUserId: wrongUserId.toString(),
            })
            await db.upsertReceipt(receipt)

            await expect(
              db.markNoteAuthoritativeByReceipt({
                noteIndex: incomingNote.noteIndex,
              }),
            ).rejects.toThrow("recipientUserId mismatch")
          } finally {
            await failStore.delete()
          }
        },
        TIMEOUT,
      )

      // -----------------------------------------------------------------
      // F5. Receipt never stored → "Receipt not found"
      // -----------------------------------------------------------------
      it(
        "rejects annotation when receipt was never stored",
        async () => {
          const failStore = await AztecIndexedDBStore.open(logger, "fail-no-receipt", true)
          try {
            const db = new LocalLedgerDb(failStore, failDataSource, {
              scope: recipientAddress,
              token: token.address,
            })

            await expect(
              db.markNoteAuthoritativeByReceipt({
                noteIndex: incomingNote.noteIndex,
              }),
            ).rejects.toThrow("Receipt not found")
          } finally {
            await failStore.delete()
          }
        },
        TIMEOUT,
      )

      // -----------------------------------------------------------------
      // F6. Non-existent noteIndex → "Note not found in NoteSource"
      // -----------------------------------------------------------------
      it(
        "rejects annotation when noteIndex does not exist in PXE",
        async () => {
          const failStore = await AztecIndexedDBStore.open(logger, "fail-no-note", true)
          try {
            const db = new LocalLedgerDb(failStore, failDataSource, {
              scope: recipientAddress,
              token: token.address,
            })

            await expect(
              db.markNoteAuthoritativeByReceipt({
                noteIndex: 999999n,
              }),
            ).rejects.toThrow("Note not found in NoteSource")
          } finally {
            await failStore.delete()
          }
        },
        TIMEOUT,
      )

      // -----------------------------------------------------------------
      // F7. Already-annotated note with different provenance → rejection
      // -----------------------------------------------------------------
      it(
        "rejects re-annotation with receipt on an already-deposit-annotated note",
        async () => {
          const failStore = await AztecIndexedDBStore.open(logger, "fail-already-annotated", true)
          try {
            const db = new LocalLedgerDb(failStore, failDataSource, {
              scope: recipientAddress,
              token: token.address,
            })

            await db.markNoteAuthoritativeDeposit({ noteIndex: incomingNote.noteIndex })

            const receipt = {
              noteHashInner: decoded.noteHashInner.toString(),
              amount: decoded.amount.toString(),
              recipientUserId: decoded.recipientUserId.toString(),
              senderTpkMHash: decoded.senderTpkMHash.toString(),
              senderKeyHash: (await computeSenderKeyHash(decoded.senderPubKey)).toString(),
              senderPubKeyHex: pubKeyToHex(decoded.senderPubKey),
              ecdsaSigHex: ecdsaSigToHex(decoded.ecdsaSig),
              l1BlockNumber: decoded.l1BlockNumber.toString(),
              verificationStatus: VerificationStatus.Pending,
            }
            await db.upsertReceipt(receipt)

            await expect(
              db.markNoteAuthoritativeByReceipt({
                noteIndex: incomingNote.noteIndex,
              }),
            ).rejects.toThrow("Note already annotated")
          } finally {
            await failStore.delete()
          }
        },
        TIMEOUT,
      )
    })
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

  // =======================================================================
  // 8. SenderChangeEvent failure cases (using real on-chain data from test 6)
  // =======================================================================
  describe("SenderChangeEvent failure cases", () => {
    let senderNoteSource: PxeDataSource
    let validSenderEvent: { decoded: DecodedSenderChangeEvent; meta: { txHash: string; l2BlockNumber: number } }

    beforeAll(async () => {
      senderNoteSource = new PxeDataSource(senderWallet.pxe)
      const senderEvents = await senderNoteSource.getSenderChangeEvents({
        contractAddress: token.address,
        fromBlock: transferBlockNumber,
        toBlock: transferBlockNumber + 1,
        scopes: [senderAddress],
      })
      expect(senderEvents.length).toBeGreaterThanOrEqual(1)
      validSenderEvent = senderEvents[0]!
    }, TIMEOUT)

    // F-SC1: SenderChangeEvent signed with a different P256 key
    it(
      "rejects SenderChangeEvent with wrong P256 key (signature mismatch)",
      async () => {
        const failStore = await AztecIndexedDBStore.open(logger, "fail-sc-wrong-key", true)
        try {
          const wrongSigner = await createMockP256Signer()

          const tampered: DecodedSenderChangeEvent = {
            ...validSenderEvent.decoded,
            senderPubKey: wrongSigner.publicKey,
          }

          const db = new LocalLedgerDb(failStore, senderNoteSource, {
            scope: senderAddress,
            token: token.address,
          })

          await expect(
            db.markChangeNoteAuthoritativeBySenderChangeEvent({
              decoded: tampered,
              meta: { txHash: validSenderEvent.meta.txHash },
            }),
          ).rejects.toThrow("ECDSA P256 signature verification failed")
        } finally {
          await failStore.delete()
        }
      },
      TIMEOUT,
    )

    // F-SC2: senderKeyHash consistency mismatch
    it(
      "rejects SenderChangeEvent when opts.senderKeyHash doesn't match pubkey",
      async () => {
        const failStore = await AztecIndexedDBStore.open(logger, "fail-sc-keyhash", true)
        try {
          const wrongKeyHash = Fr.random()

          const db = new LocalLedgerDb(failStore, senderNoteSource, {
            scope: senderAddress,
            token: token.address,
            senderKeyHash: wrongKeyHash.toString(),
          })

          await expect(
            db.markChangeNoteAuthoritativeBySenderChangeEvent({
              decoded: validSenderEvent.decoded,
              meta: { txHash: validSenderEvent.meta.txHash },
            }),
          ).rejects.toThrow("pubkey ↔ senderKeyHash consistency check failed")
        } finally {
          await failStore.delete()
        }
      },
      TIMEOUT,
    )

    // F-SC3: change note already annotated as Deposit → cross-provenance conflict
    it(
      "rejects SenderChangeEvent on a change note already annotated as Deposit",
      async () => {
        const failStore = await AztecIndexedDBStore.open(logger, "fail-sc-already-deposit", true)
        try {
          const db = new LocalLedgerDb(failStore, senderNoteSource, {
            scope: senderAddress,
            token: token.address,
          })

          const notes = await senderNoteSource.getNotes({
            token: token.address,
            scope: senderAddress,
          })
          const changeNote = notes.find(
            (n) =>
              n.amount === MINT_AMOUNT - TRANSFER_AMOUNT &&
              n.status === NoteLiveness.Active,
          )
          expect(changeNote).toBeDefined()

          await db.markNoteAuthoritativeDeposit({ noteIndex: changeNote!.noteIndex })

          await expect(
            db.markChangeNoteAuthoritativeBySenderChangeEvent({
              decoded: validSenderEvent.decoded,
              meta: { txHash: validSenderEvent.meta.txHash },
            }),
          ).rejects.toThrow("Note already annotated")
        } finally {
          await failStore.delete()
        }
      },
      TIMEOUT,
    )

    // F-SC4: idempotent re-annotation with ChangeDerived succeeds
    it(
      "succeeds idempotently when change note already has ChangeDerived annotation",
      async () => {
        const failStore = await AztecIndexedDBStore.open(logger, "fail-sc-idempotent", true)
        try {
          const db = new LocalLedgerDb(failStore, senderNoteSource, {
            scope: senderAddress,
            token: token.address,
          })

          const first = await db.markChangeNoteAuthoritativeBySenderChangeEvent({
            decoded: validSenderEvent.decoded,
            meta: { txHash: validSenderEvent.meta.txHash },
          })
          expect(first).toBeDefined()

          const second = await db.markChangeNoteAuthoritativeBySenderChangeEvent({
            decoded: validSenderEvent.decoded,
            meta: { txHash: validSenderEvent.meta.txHash },
          })
          expect(second).toBeDefined()
          expect(second!.noteHashInner).toBe(first!.noteHashInner)
        } finally {
          await failStore.delete()
        }
      },
      TIMEOUT,
    )

    // F-SC5: conservation audit passes with real on-chain data
    it(
      "auditTxConservation passes with real on-chain transfer data",
      async () => {
        const failStore = await AztecIndexedDBStore.open(logger, "fail-sc-conservation", true)
        try {
          const db = new LocalLedgerDb(failStore, senderNoteSource, {
            scope: senderAddress,
            token: token.address,
          })

          const notes = await senderNoteSource.getNotes({
            token: token.address,
            scope: senderAddress,
          })

          const txNullifiers = notes
            .filter((n) => n.status === NoteLiveness.Nullified)
            .map((n) => n.siloedNullifier)
            .filter(Boolean)

          await expect(
            db.auditTxConservation({
              txHash: validSenderEvent.meta.txHash,
              senderEvents: [{ decoded: validSenderEvent.decoded }],
              txNullifiers,
            }),
          ).resolves.toBeUndefined()
        } finally {
          await failStore.delete()
        }
      },
      TIMEOUT,
    )

    // F-SC6: conservation audit fails with tampered transferAmount
    it(
      "auditTxConservation throws with inflated transferAmount",
      async () => {
        const failStore = await AztecIndexedDBStore.open(logger, "fail-sc-inflate", true)
        try {
          const db = new LocalLedgerDb(failStore, senderNoteSource, {
            scope: senderAddress,
            token: token.address,
          })

          const notes = await senderNoteSource.getNotes({
            token: token.address,
            scope: senderAddress,
          })

          const txNullifiers = notes
            .filter((n) => n.status === NoteLiveness.Nullified)
            .map((n) => n.siloedNullifier)
            .filter(Boolean)

          const inflated: DecodedSenderChangeEvent = {
            ...validSenderEvent.decoded,
            transferAmount: validSenderEvent.decoded.transferAmount + 1n,
          }

          await expect(
            db.auditTxConservation({
              txHash: validSenderEvent.meta.txHash,
              senderEvents: [{ decoded: inflated }],
              txNullifiers,
            }),
          ).rejects.toThrow("Conservation violation")
        } finally {
          await failStore.delete()
        }
      },
      TIMEOUT,
    )
  })

  // =======================================================================
  // 9. Zero-change transfer: sentinel SenderChangeEvent emitted (all zeros),
  //    PxeDataSource filters it out, so no real event is visible.
  // =======================================================================
  describe("zero-change transfer", () => {
    const ZERO_CHANGE_MINT = 500n
    const zeroChangeRandomness = Fr.random()

    it(
      "mint fresh tokens, transfer full amount, no real SenderChangeEvent visible",
      async () => {
        const tokenAsMinter = ObsidionTokenContract.at(token.address, artifact, senderWallet)
        await tokenAsMinter.methods
          .mint_to_private(senderAddress, ZERO_CHANGE_MINT)
          .send({ from: senderAddress, fee: { paymentMethod: senderFee } })
          .wait()

        const recipientNoteHash = await computeUintNoteHashInner({
          amount: ZERO_CHANGE_MINT,
          owner: recipientAddress,
          storageSlot: PRIVATE_BALANCES_SLOT,
          randomness: zeroChangeRandomness,
        })

        const l1Client = createPublicClient({ chain: foundry, transport: http(L1_RPC_URL) })
        const blockNum = await l1Client.getBlockNumber()

        const payload = buildReceiptPayload({
          noteHashInner: recipientNoteHash,
          amount: ZERO_CHANGE_MINT,
          recipientUserId,
          senderTpkMHash,
          senderKeyHash,
          l1BlockNumber: blockNum,
        })
        const sig = await signReceipt(payload, p256Signer.privateKey)

        const capsuleData = encodeReceiptForCapsule({
          noteHashInner: recipientNoteHash,
          amount: ZERO_CHANGE_MINT,
          recipientUserId,
          senderTpkMHash,
          l1BlockNumber: blockNum,
          senderPubKey: p256Signer.publicKey,
          ecdsaSig: sig,
        })
        // Only receipt capsule — no sender-change capsule.
        // Contract emits an all-zeros sentinel SenderChangeEvent which
        // PxeDataSource.getSenderChangeEvents() filters out (transferAmount == 0).
        const capsule = new Capsule(token.address, zeroChangeRandomness, capsuleData)

        const tokenAsSender = ObsidionTokenContract.at(token.address, artifact, senderWallet)
        const zcReceipt = await tokenAsSender.methods
          .transfer_private_to_private(
            senderAddress,
            recipientAddress,
            ZERO_CHANGE_MINT,
            zeroChangeRandomness,
            0n,
          )
          .send({
            from: senderAddress,
            fee: { paymentMethod: senderFee },
            capsules: [capsule],
          })
          .wait()

        // PxeDataSource filters sentinel events (transferAmount == 0n),
        // so no real SenderChangeEvent should be visible for this transfer.
        const noteSource = new PxeDataSource(senderWallet.pxe)
        const senderEvents = await noteSource.getSenderChangeEvents({
          contractAddress: token.address,
          fromBlock: zcReceipt.blockNumber!,
          toBlock: zcReceipt.blockNumber! + 1,
          scopes: [senderAddress],
        })

        // May see events from earlier transfers in the same test suite, but
        // none should reference our zeroChangeRandomness
        const zcEvents = senderEvents.filter(
          (e) => e.decoded.noteRandomness.toString() === zeroChangeRandomness.toString(),
        )
        expect(zcEvents.length).toBe(0)
      },
      TIMEOUT,
    )
  })
})
