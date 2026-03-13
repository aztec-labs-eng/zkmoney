import "fake-indexeddb/auto"

import { beforeAll, describe, expect, it } from "vitest"
import { BaseAccount } from "@aztec/aztec.js/account"
import { Fr } from "@aztec/aztec.js/fields"
import { AztecAddress, EthAddress } from "@aztec/aztec.js/addresses"
import { Contract } from "@aztec/aztec.js/contracts"
import { createLogger } from "@aztec/foundation/log"
import { AztecIndexedDBStore } from "@aztec/kv-store/indexeddb"
import { deriveKeys } from "@aztec/stdlib/keys"

import { TokenService, TokenBridgeService, ContractService } from "../../src/index.js"
import { ObsidionWalletTest } from "../../src/obsidion/ObsidionWalletTest.js"
import { AttestedLedger, PRIVATE_BALANCES_SLOT } from "../../src/attestedLedger/attestedLedger.js"
import { PxeDataSource } from "../../src/attestedLedger/dataSource.js"
import {
  createMockAssertionProvider,
  computeSenderKeyHash,
  computeTpkMHash,
  buildReceiptPayload,
  buildSenderChangePayload,
  signReceipt,
  pubKeyToHex,
  ecdsaSigToHex,
  type P256AssertionProvider,
  type P256Signer,
} from "../../src/attestedLedger/receiptCrypto.js"
import { VerificationStatus, type NoteFacts } from "../../src/attestedLedger/types.js"
import { setupTest, SENDER_ACCOUNT_INDEX } from "../utils/index.js"

const logger = createLogger("test:balance-benchmark")

describe("Balance method performance comparison", () => {
  let wallet: ObsidionWalletTest
  let tokenService: TokenService
  let contractService: ContractService
  let realLedger: AttestedLedger
  let tokenAddress: AztecAddress

  let deployerAccount: BaseAccount
  let recipientAccount: BaseAccount
  let deployerSecretKey: Fr

  let p256Provider: P256AssertionProvider
  let p256Signer: P256Signer
  let senderKeyHash: Fr
  let senderTpkMHash: Fr

  const mintAmount = "1000"

  beforeAll(async () => {
    const primary = await setupTest()
    wallet = primary.wallet
    deployerAccount = primary.accounts[0]
    recipientAccount = primary.accounts[SENDER_ACCOUNT_INDEX]
    deployerSecretKey = primary.secretKeys[0]
    contractService = primary.contractService

    // --- P256 signer + key derivation ---
    p256Provider = await createMockAssertionProvider()
    p256Signer = p256Provider.signer
    senderKeyHash = await computeSenderKeyHash(p256Signer.publicKey)
    const deployerKeys = await deriveKeys(deployerSecretKey)
    const deployerTpkM = deployerKeys.publicKeys.masterTaggingPublicKey
    senderTpkMHash = await computeTpkMHash(deployerTpkM.x, deployerTpkM.y)

    // --- Deploy token via bridge ---
    const mockLedger = {
      buildTransferCapsule: async (args: { noteRandomness: Fr }) => {
        const capsuleData = Array(16).fill(Fr.ZERO) as Fr[]
        capsuleData[3] = args.noteRandomness
        return capsuleData
      },
      computeBalances: async () => ({ balance: 0n, migratableBalance: 0n }),
    } as unknown as AttestedLedger

    tokenService = await TokenService.create(wallet, deployerAccount, "DAI", mockLedger)
    const bridgeService = await TokenBridgeService.create(wallet, deployerAccount, tokenService)

    const bridge = await bridgeService.deployBridge(
      deployerAccount.getAddress(),
      EthAddress.ZERO,
      0n,
      { deployerAccount },
    )

    const tokenContract = await tokenService.deployToken("Dai Stablecoin", "DAI", 9, {
      minter: bridge.address,
      deployerAccount,
    })
    tokenAddress = tokenContract.address

    const bridgeArtifact = await contractService.getArtifactForContract("obsidionTokenBridge")
    const bridgeContract = Contract.at(bridge.address, bridgeArtifact, wallet)
    const bridgeSendOpts = await wallet.getDefaultSendOptions(deployerAccount.getAddress())
    await bridgeContract.methods.set_token(tokenContract.address).send(bridgeSendOpts)

    // --- Create many notes via drips ---
    // Each drip creates an independent mint note that won't be consumed.
    // We drip 20 times to build a pool of active notes.
    const DRIP_COUNT = 20
    console.log(`Creating ${DRIP_COUNT} mint notes via drips...`)
    for (let i = 0; i < DRIP_COUNT; i++) {
      const dripTx = await bridgeService.dripToken("50", { userAccount: deployerAccount })
      await dripTx.txPromise
    }

    // --- Set up REAL AttestedLedger ---
    const store = await AztecIndexedDBStore.open(logger, "balance-benchmark", true)
    realLedger = new AttestedLedger(
      store,
      new PxeDataSource(wallet.pxe, wallet.pxe.noteStore, PRIVATE_BALANCES_SLOT),
      p256Provider,
      {
        scope: deployerAccount.getAddress(),
        token: tokenContract.address,
        tpkMHash: senderTpkMHash.toString(),
        senderKeyHash: senderKeyHash.toString(),
      },
    )

    tokenService.setAttestedLedger(realLedger)

    // --- Fetch all active notes ---
    const dataSource = new PxeDataSource(wallet.pxe, wallet.pxe.noteStore)
    const allNotes = await dataSource.getNotes({
      token: tokenContract.address,
      scope: deployerAccount.getAddress(),
    })
    const activeNotes = allNotes.filter((n) => n.status === "active")
    console.log(`Total active notes for deployer: ${activeNotes.length}`)

    // --- Annotate with mixed provenance types ---
    // Split notes into 3 roughly equal groups
    const third = Math.ceil(activeNotes.length / 3)
    const depositNotes = activeNotes.slice(0, third)
    const receiptNotes = activeNotes.slice(third, third * 2)
    const changeNotes = activeNotes.slice(third * 2)

    // 1. Deposit annotations (simple)
    console.log(`Annotating ${depositNotes.length} notes as deposit...`)
    for (const note of depositNotes) {
      await realLedger.markNoteAuthoritativeDeposit({ noteHashInner: note.noteHashInner })
    }

    // 2. Receipt annotations (with real P256 signatures)
    console.log(`Annotating ${receiptNotes.length} notes as receipt (P256 signed)...`)
    for (const note of receiptNotes) {
      await annotateViaReceipt(realLedger, note)
    }

    // 3. Change-derived annotations (with real P256 signatures)
    console.log(`Annotating ${changeNotes.length} notes as change_derived (P256 signed)...`)
    for (const note of changeNotes) {
      await annotateViaChangeDerived(realLedger, note)
    }

    const balances = await realLedger.computeBalances()
    console.log(
      `After annotation — balance: ${balances.balance}, migratable: ${balances.migratableBalance}`,
    )
  })

  async function annotateViaReceipt(ledger: AttestedLedger, note: NoteFacts) {
    const payload = buildReceiptPayload({
      noteHashInner: Fr.fromString(note.noteHashInner),
      amount: note.amount,
      senderTpkMHash,
      senderKeyHash,
      l1BlockNumber: 0n,
    })
    const sig = await signReceipt(payload, p256Signer.privateKey)

    await ledger.upsertReceipt({
      noteHashInner: note.noteHashInner,
      amount: note.amount.toString(),
      senderTpkMHash: senderTpkMHash.toString(),
      senderKeyHash: senderKeyHash.toString(),
      senderPubKeyHex: pubKeyToHex(p256Signer.publicKey),
      ecdsaSigHex: ecdsaSigToHex(sig),
      l1BlockNumber: "0",
      verificationStatus: VerificationStatus.Valid,
    })

    await ledger.markNoteAuthoritativeByRecipient({ noteHashInner: note.noteHashInner })
  }

  async function annotateViaChangeDerived(ledger: AttestedLedger, note: NoteFacts) {
    const noteRandomness = Fr.fromString(note.noteRandomness)
    const recipientNoteHashInner = Fr.random()

    const payload = buildSenderChangePayload({
      recipientNoteHashInner,
      transferAmount: note.amount,
      noteRandomness,
      senderTpkMHash,
      senderKeyHash,
      l1BlockNumber: 0n,
    })
    const sig = await signReceipt(payload, p256Signer.privateKey)

    await ledger.markChangeNoteAuthoritativeBySenderEvent({
      decoded: {
        recipientNoteHashInner,
        transferAmount: note.amount,
        noteRandomness,
        senderTpkMHash,
        l1BlockNumber: 0n,
        senderPubKey: p256Signer.publicKey,
        ecdsaSig: sig,
      },
      meta: { txHash: note.txHash },
    })
  }

  it("should compare all balance method timings", async () => {
    const iterations = 5

    async function bench(name: string, fn: () => Promise<unknown>) {
      // Warm up
      await fn()

      const times: number[] = []
      let firstResult: unknown
      for (let i = 0; i < iterations; i++) {
        const start = performance.now()
        const result = await fn()
        times.push(performance.now() - start)
        if (i === 0) firstResult = result
      }
      const avg = times.reduce((a, b) => a + b, 0) / iterations
      return { name, avg, times, firstResult }
    }

    const results = [
      await bench("getPrivateBalance (PXE sim)", () =>
        tokenService.getPrivateBalance(deployerAccount),
      ),
      await bench("computeBalances (sync no-op, all annotated)", () =>
        realLedger.computeBalances(),
      ),
    ]

    // --- Benchmark with syncNewNoteAnnotations doing real work ---
    // Roll back to block 0 to create unannotated notes, then re-annotate
    // all but SYNC_NOTE_COUNT. Each iteration only resets the high-water
    // mark (not annotations) so computeBalances re-runs the event queries
    // for the 5 unannotated notes without re-annotating 15 notes each time.
    const SYNC_NOTE_COUNT = 5
    await realLedger.rollbackToBlock(0)

    const syncDataSource = new PxeDataSource(wallet.pxe, wallet.pxe.noteStore, PRIVATE_BALANCES_SLOT)
    const allNotes = await syncDataSource.getNotes({
      token: tokenAddress,
      scope: deployerAccount.getAddress(),
    })
    const activeNotes = allNotes.filter((n) => n.status === "active")
    const preAnnotated = activeNotes.slice(SYNC_NOTE_COUNT)
    for (const note of preAnnotated) {
      await realLedger.markNoteAuthoritativeDeposit({ noteHashInner: note.noteHashInner })
    }

    const syncBench = await bench(
      `computeBalances (sync ${SYNC_NOTE_COUNT} unannotated notes)`,
      async () => {
        // Reset only the high-water mark so sync re-runs event queries,
        // but annotations stay intact — no re-annotation overhead.
        await realLedger.resetSyncState()
        return realLedger.computeBalances()
      },
    )
    results.push(syncBench)

    console.log("\n=== Balance Method Performance ===")
    for (const r of results) {
      console.log(
        `${r.name.padEnd(55)} avg: ${r.avg.toFixed(2)}ms  (${r.times
          .map((t) => t.toFixed(1))
          .join(", ")})`,
      )
    }
    const baseline = results[0]!.avg
    console.log("\nRatios (vs getPrivateBalance):")
    for (const r of results.slice(1)) {
      console.log(`  ${r.name.padEnd(53)} ${(r.avg / baseline).toFixed(2)}x`)
    }
    console.log("\nResults:")
    for (const r of results) {
      console.log(
        `  ${r.name}: ${JSON.stringify(r.firstResult, (_, v) =>
          typeof v === "bigint" ? v.toString() : v,
        )}`,
      )
    }
    console.log("==================================\n")

    for (const r of results) {
      expect(r.avg).toBeGreaterThan(0)
    }
  })
})
