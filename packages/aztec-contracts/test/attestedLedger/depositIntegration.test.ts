import "fake-indexeddb/auto"
import { type SponsoredFeePaymentMethod } from "@aztec/aztec.js/fee"
import { createLogger } from "@aztec/foundation/log"
import { AztecIndexedDBStore } from "@aztec/kv-store/indexeddb"
import { afterAll, beforeAll, describe, expect, it } from "vitest"
import { createExtendedL1Client } from "@aztec/ethereum/client"
import { TestERC20Abi, TestERC20Bytecode } from "@aztec/l1-artifacts"
import { deployL1Contract } from "@aztec/ethereum/deploy-l1-contract"
import { EthAddress } from "@aztec/aztec.js/addresses"
import type { AztecAddress } from "@aztec/aztec.js/addresses"
import { foundry } from "viem/chains"

import { PxeDataSource, L1DataSource } from "../../src/attestedLedger/dataSource.js"
import { AttestedLedger } from "../../src/attestedLedger/attestedLedger.js"
import { createMockAssertionProvider } from "../../src/attestedLedger/receiptCrypto.js"
import {
  AuthoritativeStatus,
  NoteLiveness,
  ProvenanceType,
  type DepositRecord,
} from "../../src/attestedLedger/types.js"
import { CrossChainTestHarness } from "../aztec/cross_chain_test_harness.js"
import { setupTest } from "../utils/helper.js"
import { TIMEOUT, L1_RPC_URL } from "../utils/constants.js"
import type { ObsidionWalletTest } from "../../src/obsidion/ObsidionWalletTest.js"

// ---------------------------------------------------------------------------
// Constants
// ---------------------------------------------------------------------------

const logger = createLogger("test:deposit-integration")
const TEST_MNEMONIC = "test test test test test test test test test test test junk"
const BRIDGE_AMOUNT = 500n

// ---------------------------------------------------------------------------
// Tests
// ---------------------------------------------------------------------------

describe("L1 deposit → L2 claim → LocalLedger annotation (on-chain)", () => {
  let wallet: ObsidionWalletTest
  let ownerAddress: AztecAddress
  let senderFee: SponsoredFeePaymentMethod
  let harness: CrossChainTestHarness
  let store: AztecIndexedDBStore

  let claimTxHash: string
  let depositBlockNumber: bigint

  beforeAll(async () => {
    const primary = await setupTest(false)
    wallet = primary.wallet
    ownerAddress = primary.accounts[0]!.getAddress()
    senderFee = primary.sponsoredFeePaymentMethod

    const l1Client = createExtendedL1Client([L1_RPC_URL], TEST_MNEMONIC, foundry)
    const ethAccount = (await l1Client.getAddresses())[0]

    // Deploy a fresh TestERC20 on L1 for the bridge
    const { address: erc20Address } = await deployL1Contract(
      l1Client,
      TestERC20Abi,
      TestERC20Bytecode,
      ["TestToken", "TT", ethAccount],
    )
    logger.info(`TestERC20 deployed at ${erc20Address}`)

    // Set up the cross-chain harness (deploys L1 TokenPortal + L2 Token + L2 TokenBridge)
    harness = await CrossChainTestHarness.new(
      primary.node,
      l1Client,
      wallet,
      ownerAddress,
      logger,
      EthAddress.fromString(erc20Address.toString()),
    )

    store = await AztecIndexedDBStore.open(logger, "deposit-ledger", true)
  }, TIMEOUT)

  afterAll(async () => {
    await store?.delete()
  })

  // -----------------------------------------------------------------------
  // 1. L1 deposit → L2 claim private
  // -----------------------------------------------------------------------
  it(
    "deposits on L1 and claims privately on L2",
    async () => {
      // Mint ERC20 on L1 and bridge to L2 privately
      await harness.mintTokensOnL1(BRIDGE_AMOUNT)
      const claim = await harness.sendTokensToPortalPrivate(BRIDGE_AMOUNT)

      logger.info(
        `L1 deposit done: messageKey=${claim.messageHash}, leafIndex=${claim.messageLeafIndex}`,
      )
      depositBlockNumber = await harness.l1Client.getBlockNumber()

      // Make the L1→L2 message consumable on L2
      await harness.makeMessageConsumable(claim.messageHash)

      // Claim privately on L2
      const claimReceipt = await harness.l2Bridge.methods
        .claim_private(ownerAddress, claim.claimAmount, claim.claimSecret, claim.messageLeafIndex)
        .send({ from: ownerAddress })

      claimTxHash = claimReceipt.txHash.toString()
      logger.info(`L2 claim tx: ${claimTxHash}`)

      // Verify balance
      await harness.expectPrivateBalanceOnL2(ownerAddress, BRIDGE_AMOUNT)
    },
    TIMEOUT,
  )

  // -----------------------------------------------------------------------
  // 2. PxeDataSource sees the claimed note
  // -----------------------------------------------------------------------
  it(
    "PxeDataSource sees the claimed deposit note",
    async () => {
      const noteSource = new PxeDataSource(wallet.pxe, wallet.pxe.noteStore)
      const notes = await noteSource.getNotes({
        token: harness.l2Token.address,
        scope: ownerAddress,
      })

      const depositNote = notes.find(
        (n) => n.amount === BRIDGE_AMOUNT && n.status === NoteLiveness.Active,
      )
      expect(depositNote).toBeDefined()
      expect(depositNote!.noteHashInner).toBeTruthy()
    },
    TIMEOUT,
  )

  // -----------------------------------------------------------------------
  // 3. L1DataSource scans deposit events
  // -----------------------------------------------------------------------
  it(
    "L1DataSource.getPrivateDepositEvents returns the deposit event",
    async () => {
      const l1 = new L1DataSource(L1_RPC_URL, foundry)
      const events = await l1.getPrivateDepositEvents({
        portalAddress: harness.tokenPortalAddress.toString() as `0x${string}`,
        fromBlock: 0n,
        toBlock: depositBlockNumber + 10n,
      })

      expect(events.length).toBeGreaterThanOrEqual(1)

      const matched = events.find((e) => e.amount === BRIDGE_AMOUNT)
      expect(matched).toBeDefined()
      expect(matched!.messageKey).toBeTruthy()
      expect(matched!.messageLeafIndex).toBeTypeOf("bigint")
      expect(matched!.l1TxHash).toBeTruthy()
    },
    TIMEOUT,
  )

  // -----------------------------------------------------------------------
  // 4. Initial flow: upsertDeposit + markNoteAuthoritativeDeposit
  // -----------------------------------------------------------------------
  it(
    "annotates deposit note via upsertDeposit + markNoteAuthoritativeDeposit",
    async () => {
      const noteSource = new PxeDataSource(wallet.pxe, wallet.pxe.noteStore)
      const db = new AttestedLedger(store, noteSource, await createMockAssertionProvider(), {
        scope: ownerAddress,
        token: harness.l2Token.address,
      })

      // Get the L1 event to build the DepositRecord
      const l1 = new L1DataSource(L1_RPC_URL, foundry)
      const events = await l1.getPrivateDepositEvents({
        portalAddress: harness.tokenPortalAddress.toString() as `0x${string}`,
      })
      const evt = events.find((e) => e.amount === BRIDGE_AMOUNT)!

      const depositKey = `${evt.messageKey}:${evt.messageLeafIndex}`
      const record: DepositRecord = {
        depositKey,
        l1BlockNumber: evt.l1BlockNumber.toString(),
        amount: evt.amount.toString(),
        messageKey: evt.messageKey,
        messageLeafIndex: evt.messageLeafIndex.toString(),
        claimSecretHash: evt.secretHashForL2MessageConsumption,
        l2ClaimTxHash: claimTxHash,
      }
      await db.upsertDeposit(record)

      // Find the deposit note
      const notes = await noteSource.getNotes({
        token: harness.l2Token.address,
        scope: ownerAddress,
      })
      const depositNote = notes.find(
        (n) => n.amount === BRIDGE_AMOUNT && n.status === NoteLiveness.Active,
      )!

      await db.markNoteAuthoritativeDeposit({
        noteHashInner: depositNote.noteHashInner,
        depositKey,
      })

      // Verify annotation
      const ann = await db.getAnnotation(depositNote.noteHashInner)
      expect(ann?.authoritativeStatus).toBe(AuthoritativeStatus.Authoritative)
      expect(ann?.provenanceType).toBe(ProvenanceType.Deposit)

      // Verify deposit record was updated with noteHashInner
      const stored = await db.getDeposit(depositKey)
      expect(stored?.noteHashInner).toBe(depositNote.noteHashInner)

      // Verify balance
      const balances = await db.computeBalances()
      expect(balances.balance).toBe(BRIDGE_AMOUNT)
    },
    TIMEOUT,
  )

  // -----------------------------------------------------------------------
  // 5. Rehydrate: wipe annotations, recover from L1 events
  // -----------------------------------------------------------------------
  it(
    "rehydrateDepositNotes matches L1 events to un-annotated L2 notes by amount",
    async () => {
      const freshStore = await AztecIndexedDBStore.open(logger, "rehydrate-deposit", true)
      try {
        const noteSource = new PxeDataSource(wallet.pxe, wallet.pxe.noteStore)
        const db = new AttestedLedger(freshStore, noteSource, await createMockAssertionProvider(), {
          scope: ownerAddress,
          token: harness.l2Token.address,
        })

        // Before rehydrate: no annotations
        const balancesBefore = await db.computeBalances()
        expect(balancesBefore.balance).toBe(0n)
        // un-annotated note excluded from balance

        // Scan L1 for deposit events
        const l1 = new L1DataSource(L1_RPC_URL, foundry)
        const l1Events = await l1.getPrivateDepositEvents({
          portalAddress: harness.tokenPortalAddress.toString() as `0x${string}`,
        })

        // Rehydrate
        const result = await db.rehydrateDepositNotes({ l1Events })
        expect(result.matched).toBe(1)
        expect(result.unmatched).toBe(0)

        // After rehydrate: annotation exists
        const balancesAfter = await db.computeBalances()
        expect(balancesAfter.balance).toBe(BRIDGE_AMOUNT)
      } finally {
        await freshStore.delete()
      }
    },
    TIMEOUT,
  )

  // -----------------------------------------------------------------------
  // Failure / attack cases
  // -----------------------------------------------------------------------
  describe("failure cases", () => {
    // 6. linkDepositToClaimTx throws for unknown key
    it("linkDepositToClaimTx throws for non-existent deposit key", async () => {
      const noteSource = new PxeDataSource(wallet.pxe, wallet.pxe.noteStore)
      const db = new AttestedLedger(store, noteSource, await createMockAssertionProvider(), {
        scope: ownerAddress,
        token: harness.l2Token.address,
      })

      await expect(db.linkDepositToClaimTx("0xdead:999", "0xfake_tx_hash")).rejects.toThrow(
        "Deposit not found: 0xdead:999",
      )
    })

    // 7. Rehydrate idempotency — second run finds no unannotated notes
    it(
      // `store` already has the annotation from test 4
      "rehydrateDepositNotes is idempotent (second run matches nothing)",
      async () => {
        const noteSource = new PxeDataSource(wallet.pxe, wallet.pxe.noteStore)
        const db = new AttestedLedger(store, noteSource, await createMockAssertionProvider(), {
          scope: ownerAddress,
          token: harness.l2Token.address,
        })

        const l1 = new L1DataSource(L1_RPC_URL, foundry)
        const l1Events = await l1.getPrivateDepositEvents({
          portalAddress: harness.tokenPortalAddress.toString() as `0x${string}`,
        })

        // `store` already has the annotation from test 4
        const result = await db.rehydrateDepositNotes({ l1Events })
        expect(result.matched).toBe(0)
        expect(result.unmatched).toBe(1)
      },
      TIMEOUT,
    )

    // 8. Unclaimed L1 deposit (different amount) is unmatched by rehydrate
    it(
      "unclaimed L1 deposit with non-matching amount is unmatched by rehydrate",
      async () => {
        const UNCLAIMED_AMOUNT = 200n
        await harness.mintTokensOnL1(UNCLAIMED_AMOUNT)
        await harness.sendTokensToPortalPrivate(UNCLAIMED_AMOUNT)

        const freshStore = await AztecIndexedDBStore.open(logger, "rehydrate-unclaimed", true)
        try {
          const noteSource = new PxeDataSource(wallet.pxe, wallet.pxe.noteStore)
          const db = new AttestedLedger(freshStore, noteSource, await createMockAssertionProvider(), {
            scope: ownerAddress,
            token: harness.l2Token.address,
          })

          const l1 = new L1DataSource(L1_RPC_URL, foundry)
          const l1Events = await l1.getPrivateDepositEvents({
            portalAddress: harness.tokenPortalAddress.toString() as `0x${string}`,
          })
          expect(l1Events.length).toBe(2)

          const result = await db.rehydrateDepositNotes({ l1Events })
          expect(result.matched).toBe(1)
          expect(result.unmatched).toBe(1)

          const balances = await db.computeBalances()
          expect(balances.balance).toBe(BRIDGE_AMOUNT)
        } finally {
          await freshStore.delete()
        }
      },
      TIMEOUT,
    )

    // 9. Duplicate same-amount L1 deposit (unclaimed) — only one L2 note exists
    it(
      "excess same-amount L1 deposits: rehydrate pairs 1:1, rest are unmatched",
      async () => {
        await harness.mintTokensOnL1(BRIDGE_AMOUNT)
        await harness.sendTokensToPortalPrivate(BRIDGE_AMOUNT)

        const freshStore = await AztecIndexedDBStore.open(logger, "rehydrate-dup-real", true)
        try {
          const noteSource = new PxeDataSource(wallet.pxe, wallet.pxe.noteStore)
          const db = new AttestedLedger(freshStore, noteSource, await createMockAssertionProvider(), {
            scope: ownerAddress,
            token: harness.l2Token.address,
          })

          const l1 = new L1DataSource(L1_RPC_URL, foundry)
          const l1Events = await l1.getPrivateDepositEvents({
            portalAddress: harness.tokenPortalAddress.toString() as `0x${string}`,
          })
          // 3 events total: original 500n + unclaimed 200n from test 8 + unclaimed 500n from this test
          expect(l1Events.length).toBe(3)

          const result = await db.rehydrateDepositNotes({ l1Events })
          expect(result.matched).toBe(1)
          expect(result.unmatched).toBe(2)

          const balances = await db.computeBalances()
          expect(balances.balance).toBe(BRIDGE_AMOUNT)
        } finally {
          await freshStore.delete()
        }
      },
      TIMEOUT,
    )

    // 10. markNoteAuthoritativeDeposit with non-existent depositKey silently skips the link
    it(
      "markNoteAuthoritativeDeposit with bogus depositKey still annotates but does not create a DepositRecord",
      async () => {
        const freshStore = await AztecIndexedDBStore.open(logger, "bogus-dkey", true)
        try {
          const noteSource = new PxeDataSource(wallet.pxe, wallet.pxe.noteStore)
          const db = new AttestedLedger(freshStore, noteSource, await createMockAssertionProvider(), {
            scope: ownerAddress,
            token: harness.l2Token.address,
          })

          const notes = await noteSource.getNotes({
            token: harness.l2Token.address,
            scope: ownerAddress,
          })
          const depositNote = notes.find(
            (n) => n.amount === BRIDGE_AMOUNT && n.status === NoteLiveness.Active,
          )!

          const bogusKey = "0xdoesnotexist:42"
          await db.markNoteAuthoritativeDeposit({
            noteHashInner: depositNote.noteHashInner,
            depositKey: bogusKey,
          })

          const ann = await db.getAnnotation(depositNote.noteHashInner)
          expect(ann?.authoritativeStatus).toBe(AuthoritativeStatus.Authoritative)
          expect(ann?.provenanceType).toBe(ProvenanceType.Deposit)

          const record = await db.getDeposit(bogusKey)
          expect(record).toBeUndefined()
        } finally {
          await freshStore.delete()
        }
      },
      TIMEOUT,
    )
  })
})
