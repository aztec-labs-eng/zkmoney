import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { provingProgress } from "@obsidion/proving-progress"
import { PaylinkActionEnum, QueueStatus } from "@obsidion/sdk"
import {
  AccountStorage,
  NetworkStorage,
  TransactionStorage,
  TxLifecycleService,
  WithdrawalStorage,
} from "../../../src/core"
import { TransactionTracker } from "../../../src/core/services/transactions/TransactionTracker"
import { createTransactionObject } from "../../../src/core/services/transactions/transactionFactories"
import type { PaylinkTransaction, TokenInTxService } from "../../../src/types"
import type { Address, Hash } from "viem"
import type { WithdrawalRecord } from "../../../src/core/services/bridge/types"
import { InMemoryStorageAdapter } from "../../__test-helpers__/InMemoryStorageAdapter"

const VALID_RECIPIENT = "0x1234567890abcdef1234567890abcdef12345678" as Address
const VALID_TX = ("0x" + "ab".repeat(32)) as Hash

const resetSingletons = () => {
  ;(AccountStorage as unknown as { instance: AccountStorage | null }).instance = null
  ;(TransactionStorage as unknown as { instance: TransactionStorage | null }).instance = null
  ;(NetworkStorage as unknown as { instance: NetworkStorage | null }).instance = null
  ;(TransactionTracker as unknown as { instance: TransactionTracker | null }).instance = null
  ;(WithdrawalStorage as unknown as { instance: WithdrawalStorage | null }).instance = null
  TxLifecycleService.reset()
}

const setup = async () => {
  resetSingletons()
  const adapter = new InMemoryStorageAdapter()
  AccountStorage.get(adapter)
  const transactions = TransactionStorage.get(adapter)
  const withdrawals = WithdrawalStorage.get(adapter)
  await withdrawals.load()
  const lifecycle = TxLifecycleService.get()
  return { adapter, transactions, withdrawals, lifecycle }
}

const sampleToken = (): TokenInTxService => ({
  name: "USDC",
  decimals: 6,
  logo: "https://example.com/usdc.png",
  price: 1,
  symbol: "USDC",
  address: "0xtoken",
  amount: 5,
  hasUnknownAmount: false,
})

const sampleWithdrawal = (overrides: Partial<WithdrawalRecord> = {}): WithdrawalRecord => ({
  localId: "wdraw_test_1",
  recipient: VALID_RECIPIENT,
  recipientProvenance: "saved-recipient",
  amount: "1.0",
  tokenSymbol: "USDC",
  phase: "submitting",
  startTime: 1_700_000_000_000,
  ...overrides,
})

describe("TxLifecycleService — U5 cross-store cancel router", () => {
  beforeEach(() => {
    resetSingletons()
    provingProgress.emitReset()
  })

  afterEach(() => {
    vi.restoreAllMocks()
    provingProgress.emitReset()
    TxLifecycleService.reset()
  })

  describe("cancelPreSubmitByQueueId — registry-based dispatch", () => {
    it("routes a registered withdrawal queueId to WithdrawalStorage.cancelByLocalId", async () => {
      const { lifecycle, withdrawals } = await setup()
      await withdrawals.create(sampleWithdrawal({ localId: "wdraw_abc" }))
      lifecycle.registerRowSource("wdraw_abc", "withdrawal")

      await lifecycle.cancelPreSubmitByQueueId("wdraw_abc")

      const patched = withdrawals.get("wdraw_abc")
      expect(patched?.phase).toBe("failed")
      expect(patched?.cancelReason).toBe("before-signing")
    })

    it("routes a registered transaction queueId to TransactionStorage", async () => {
      const { lifecycle, transactions, withdrawals } = await setup()
      await lifecycle.recordPreSubmitSendRow("q-send-1", "op-1", {
        token: sampleToken(),
        recipient: "0xrecipient",
      })
      // Seed an empty withdrawal store so we can prove the send didn't
      // accidentally land there via the prefix fallback.
      expect(withdrawals.list()).toHaveLength(0)

      await lifecycle.cancelPreSubmitByQueueId("q-send-1")

      const txs = await transactions.getTransactions()
      expect(txs).toHaveLength(1)
      expect(txs[0].detailedStatus).toBe(QueueStatus.CANCELLED)
      expect(withdrawals.list()).toHaveLength(0)
    })
  })

  describe("cancelPreSubmitByQueueId — persisted-row fallback (cold launch / replay)", () => {
    it("registry miss + WithdrawalStorage has the row → routes to WithdrawalStorage", async () => {
      const { lifecycle, withdrawals } = await setup()
      // Simulate cold launch: row exists in WithdrawalStorage but the
      // in-memory registry is empty (boot ran but synth-row writer didn't
      // re-register). The persisted-row probe finds it and routes correctly.
      await withdrawals.create(sampleWithdrawal({ localId: "wdraw_cold" }))

      await lifecycle.cancelPreSubmitByQueueId("wdraw_cold")

      const patched = withdrawals.get("wdraw_cold")
      expect(patched?.phase).toBe("failed")
      expect(patched?.cancelReason).toBe("before-signing")
    })

    it("registry miss + non-prefixed `localId` routes via persisted-row probe (NOT via queueId prefix parse)", async () => {
      // Locks the design intent: routing comes from the persisted-row probe,
      // NOT from parsing the queueId. The `wdraw_*` prefix is a debug
      // breadcrumb only — a withdrawal row whose localId lacks the prefix
      // still routes to "withdrawal" because the probe finds it.
      const { lifecycle, withdrawals } = await setup()
      await withdrawals.create(sampleWithdrawal({ localId: "non_prefixed_id" }))

      await lifecycle.cancelPreSubmitByQueueId("non_prefixed_id")

      expect(withdrawals.get("non_prefixed_id")?.phase).toBe("failed")
    })

    it("registry miss + both stores empty → defaults to 'transaction'", async () => {
      const { lifecycle, transactions, withdrawals } = await setup()
      // Pre-seed a transaction row and skip recordPreSubmitSendRow's
      // registration by writing the synth row through TransactionStorage
      // directly. WithdrawalStorage stays empty so the persisted-row probe
      // misses and the fallback defaults to "transaction".
      await transactions.addPreSubmitTokenTransaction(
        "send-no-registry",
        "op-2",
        sampleToken(),
        "0xrecipient",
      )

      await lifecycle.cancelPreSubmitByQueueId("send-no-registry")

      const txs = await transactions.getTransactions()
      expect(txs[0].detailedStatus).toBe(QueueStatus.CANCELLED)
      expect(withdrawals.list()).toHaveLength(0)
    })

    it("registry miss + un-bootstrapped WithdrawalStorage singleton → defaults to 'transaction' without throwing", async () => {
      // Front-core unit-test scenario: a TxLifecycleService caller exercises
      // the cancel router without initializing WithdrawalStorage at all.
      // The narrow try/catch in `resolveRowSource` absorbs the documented
      // bootstrap-error string and falls through to "transaction" default.
      // (The catch is narrow — any other error rethrows.)
      resetSingletons()
      const adapter = new InMemoryStorageAdapter()
      AccountStorage.get(adapter)
      const transactions = TransactionStorage.get(adapter)
      // Deliberately do NOT bootstrap WithdrawalStorage.
      const lifecycle = TxLifecycleService.get()

      await transactions.addPreSubmitTokenTransaction(
        "send-no-wdraw-bootstrap",
        "op-3",
        sampleToken(),
        "0xrecipient",
      )

      await expect(
        lifecycle.cancelPreSubmitByQueueId("send-no-wdraw-bootstrap"),
      ).resolves.not.toThrow()

      const txs = await transactions.getTransactions()
      expect(txs[0].detailedStatus).toBe(QueueStatus.CANCELLED)
    })

    it("registry miss + WithdrawalStorage.get() throws a NON-bootstrap error → router rethrows (narrow catch)", async () => {
      // The catch in `resolveRowSource` is narrow on purpose: it absorbs
      // ONLY the documented bootstrap-error string. Any other error from
      // WithdrawalStorage (corrupt state, programmer error, etc.) MUST
      // surface so a future real storage bug isn't silently routed to
      // "transaction" and miscategorized as a transaction cancel.
      const { lifecycle, withdrawals } = await setup()
      const realError = new Error("withdrawal storage corrupted: unexpected enum value")
      vi.spyOn(withdrawals, "get").mockImplementation(() => {
        throw realError
      })

      await expect(
        lifecycle.cancelPreSubmitByQueueId("any-queue-id"),
      ).rejects.toBe(realError)
    })
  })

  describe("registerRowSource lifecycle", () => {
    it("recordPreSubmitSendRow auto-registers the row source as 'transaction'", async () => {
      const { lifecycle, withdrawals } = await setup()
      await lifecycle.recordPreSubmitSendRow("q-auto", "op-auto", {
        token: sampleToken(),
        recipient: "0xrecipient",
      })

      // Register a withdrawal under the same prefix (defensive — would
      // overwrite the auto-registration). We assert the auto-registration
      // routed to TransactionStorage by NOT pre-creating a withdrawal row.
      await lifecycle.cancelPreSubmitByQueueId("q-auto")

      // No withdrawal row was created, no patch happened — confirms
      // `cancelPreSubmitByQueueId` followed the registered `"transaction"`
      // source rather than the prefix fallback (which would have failed
      // anyway since the queueId doesn't start with `wdraw_`).
      expect(withdrawals.list()).toHaveLength(0)
    })

    it("unregisterRowSource frees the entry: re-registering as 'transaction' flips dispatch", async () => {
      // Locks the unregister behavior end-to-end: register as withdrawal,
      // unregister, re-register as transaction, then call the router and
      // observe the dispatch reaches TransactionStorage and NOT
      // WithdrawalStorage.
      const { lifecycle, transactions, withdrawals } = await setup()
      lifecycle.registerRowSource("wdraw_freed", "withdrawal")
      lifecycle.unregisterRowSource("wdraw_freed")
      lifecycle.registerRowSource("wdraw_freed", "transaction")
      // Seed a transaction row keyed by the same id so the router's
      // dispatch has somewhere to land — without a row the assertion below
      // would still pass, but with one we also confirm the route reaches
      // TransactionStorage rather than throwing.
      await transactions.addPreSubmitTokenTransaction(
        "wdraw_freed",
        "op-freed",
        sampleToken(),
        "0xrecipient",
      )

      await lifecycle.cancelPreSubmitByQueueId("wdraw_freed")

      const txs = await transactions.getTransactions()
      expect(txs).toHaveLength(1)
      expect(txs[0].detailedStatus).toBe(QueueStatus.CANCELLED)
      // WithdrawalStorage was never touched — the original "withdrawal"
      // registry entry was cleared by unregisterRowSource.
      expect(withdrawals.list()).toHaveLength(0)
    })

    it("recordPreSubmitWithdrawRow auto-registers the row source as 'withdrawal' AND seeds WithdrawalStorage", async () => {
      const { lifecycle, withdrawals, transactions } = await setup()
      const seed = sampleWithdrawal({ localId: "wdraw_auto" })
      await lifecycle.recordPreSubmitWithdrawRow(seed)

      // Storage write landed.
      expect(withdrawals.get("wdraw_auto")).toMatchObject({
        localId: "wdraw_auto",
        phase: "submitting",
      })

      // Cancel routes via the registered "withdrawal" source — verify by
      // observing the WithdrawalStorage row gets patched, NOT TransactionStorage.
      await lifecycle.cancelPreSubmitByQueueId("wdraw_auto")
      expect(withdrawals.get("wdraw_auto")?.phase).toBe("failed")
      expect(withdrawals.get("wdraw_auto")?.cancelReason).toBe("before-signing")
      expect(await transactions.getTransactions()).toHaveLength(0)
    })

    it("recordPreSubmitWithdrawRow does NOT populate the op-id ↔ queue-id maps (deliberate asymmetry)", async () => {
      // The bridge in subscribeToProvingProgress writes patches into
      // TransactionStorage only — populating the op-id maps for withdraw
      // rows would silently no-op AND emit confusing console.errors. Locks
      // the deliberate asymmetry; if a future contributor adds population
      // here, they MUST also gate the bridge handler on row source.
      const { lifecycle } = await setup()
      const seed = sampleWithdrawal({
        localId: "wdraw_no_opmap",
        operationId: "wdraw_op_xyz",
      })
      await lifecycle.recordPreSubmitWithdrawRow(seed)

      // Reach into the private maps via cast — testing-only invariant lock.
      type LifecycleInternals = {
        operationToQueueId: Map<string, string>
        queueIdToOperationId: Map<string, string>
      }
      const internals = lifecycle as unknown as LifecycleInternals
      expect(internals.operationToQueueId.get("wdraw_op_xyz")).toBeUndefined()
      expect(internals.queueIdToOperationId.get("wdraw_no_opmap")).toBeUndefined()
    })
  })

  // U3: `recordPreSubmitPaylinkRow` is the single auto-registering writer for
  // every paylink-flavored pre-submit synth row — `paylink-create` (back-compat
  // default), `paylink-claim`, and `paylink-refund`. The `flavor` discriminator
  // now also accepts `"zk"` so ZK claim rows can be distinguished from email
  // claim rows at the presenter layer.
  describe("recordPreSubmitPaylinkRow — claim & refund kinds with widened flavor", () => {
    it("writes a claim row with flavor='direct' and kind='paylink-claim'", async () => {
      const { lifecycle, transactions } = await setup()
      await lifecycle.recordPreSubmitPaylinkRow("q-claim-direct", "op-claim-direct", {
        action: PaylinkActionEnum.CLAIM,
        flavor: "direct",
        token: sampleToken(),
        kind: "paylink-claim",
      })

      const txs = await transactions.getTransactions()
      expect(txs).toHaveLength(1)
      expect(txs[0]).toMatchObject({
        queueId: "q-claim-direct",
        operationId: "op-claim-direct",
        emailPaymentAction: PaylinkActionEnum.CLAIM,
        flavor: "direct",
        kind: "paylink-claim",
        txHash: "",
        detailedStatus: QueueStatus.PENDING,
      })
    })

    it("writes a claim row with flavor='email' and kind='paylink-claim'", async () => {
      const { lifecycle, transactions } = await setup()
      await lifecycle.recordPreSubmitPaylinkRow("q-claim-email", "op-claim-email", {
        action: PaylinkActionEnum.CLAIM,
        flavor: "email",
        token: sampleToken(),
        to: "recipient@example.com",
        payToEmailSecret: "claim-secret",
        kind: "paylink-claim",
      })

      const txs = await transactions.getTransactions()
      expect(txs[0]).toMatchObject({
        flavor: "email",
        kind: "paylink-claim",
        to: "recipient@example.com",
        payToEmailSecret: "claim-secret",
      })
    })

    it("writes a claim row with flavor='zk' and kind='paylink-claim'", async () => {
      const { lifecycle, transactions } = await setup()
      await lifecycle.recordPreSubmitPaylinkRow("q-claim-zk", "op-claim-zk", {
        action: PaylinkActionEnum.CLAIM,
        flavor: "zk",
        token: sampleToken(),
        kind: "paylink-claim",
      })

      const txs = await transactions.getTransactions()
      expect(txs[0]).toMatchObject({
        flavor: "zk",
        kind: "paylink-claim",
      })
    })

    it("writes a refund row with flavor='direct' and kind='paylink-refund'", async () => {
      const { lifecycle, transactions } = await setup()
      await lifecycle.recordPreSubmitPaylinkRow("q-refund-direct", "op-refund-direct", {
        action: PaylinkActionEnum.CLAIM_BACK,
        flavor: "direct",
        token: sampleToken(),
        kind: "paylink-refund",
      })

      const txs = await transactions.getTransactions()
      expect(txs[0]).toMatchObject({
        emailPaymentAction: PaylinkActionEnum.CLAIM_BACK,
        flavor: "direct",
        kind: "paylink-refund",
      })
    })

    it("writes a refund row with flavor='email' and kind='paylink-refund'", async () => {
      const { lifecycle, transactions } = await setup()
      await lifecycle.recordPreSubmitPaylinkRow("q-refund-email", "op-refund-email", {
        action: PaylinkActionEnum.CLAIM_BACK,
        flavor: "email",
        token: sampleToken(),
        to: "recipient@example.com",
        payToEmailSecret: "refund-secret",
        kind: "paylink-refund",
      })

      const txs = await transactions.getTransactions()
      expect(txs[0]).toMatchObject({
        flavor: "email",
        kind: "paylink-refund",
        payToEmailSecret: "refund-secret",
      })
    })

    it("registers row source as 'transaction' and populates the operationId map", async () => {
      const { lifecycle } = await setup()
      await lifecycle.recordPreSubmitPaylinkRow("q-claim-routing", "op-claim-routing", {
        action: PaylinkActionEnum.CLAIM,
        flavor: "zk",
        token: sampleToken(),
        kind: "paylink-claim",
      })

      type LifecycleInternals = {
        operationToQueueId: Map<string, string>
        queueIdToOperationId: Map<string, string>
        rowSourceRegistry: Map<string, string>
      }
      const internals = lifecycle as unknown as LifecycleInternals
      expect(internals.operationToQueueId.get("op-claim-routing")).toBe("q-claim-routing")
      expect(internals.queueIdToOperationId.get("q-claim-routing")).toBe("op-claim-routing")
      expect(internals.rowSourceRegistry.get("q-claim-routing")).toBe("transaction")
    })

    it("cancelPreSubmitByQueueId for a claim row writes CANCELLED via updateTransactionCompletion", async () => {
      const { lifecycle, transactions } = await setup()
      await lifecycle.recordPreSubmitPaylinkRow("q-claim-cancel", "op-claim-cancel", {
        action: PaylinkActionEnum.CLAIM,
        flavor: "email",
        token: sampleToken(),
        to: "user@example.com",
        payToEmailSecret: "secret-to-scrub",
        kind: "paylink-claim",
      })

      await lifecycle.cancelPreSubmitByQueueId("q-claim-cancel")

      const txs = await transactions.getTransactions()
      expect(txs).toHaveLength(1)
      expect(txs[0].detailedStatus).toBe(QueueStatus.CANCELLED)
      expect(txs[0].status).toBe("failed")
      expect(txs[0].queueId).toBeUndefined()
    })

    it("cancelPreSubmitByQueueId for a refund row writes CANCELLED via updateTransactionCompletion", async () => {
      const { lifecycle, transactions } = await setup()
      await lifecycle.recordPreSubmitPaylinkRow("q-refund-cancel", "op-refund-cancel", {
        action: PaylinkActionEnum.CLAIM_BACK,
        flavor: "direct",
        token: sampleToken(),
        kind: "paylink-refund",
      })

      await lifecycle.cancelPreSubmitByQueueId("q-refund-cancel")

      const txs = await transactions.getTransactions()
      expect(txs[0].detailedStatus).toBe(QueueStatus.CANCELLED)
      expect(txs[0].status).toBe("failed")
    })

    it("monotonicity guard: late SUCCESS/FAILED after CANCELLED is a no-op on a claim row", async () => {
      const { lifecycle, transactions } = await setup()
      await lifecycle.recordPreSubmitPaylinkRow("q-claim-monoton", "op-claim-monoton", {
        action: PaylinkActionEnum.CLAIM,
        flavor: "zk",
        token: sampleToken(),
        kind: "paylink-claim",
      })

      await lifecycle.cancelPreSubmitByQueueId("q-claim-monoton")
      // Restore queueId so the stale SUCCESS write can re-find the row and
      // exercise the guard (cancel cleared the queueId on its way out — a
      // stale polling-loop tick in production would observe the txHash, not
      // the cleared queueId, but we test the guard via queueId here for
      // simplicity).
      await transactions.updateTransaction(
        (tx) => tx.detailedStatus === QueueStatus.CANCELLED,
        (tx) => {
          tx.queueId = "q-claim-monoton"
        },
      )
      await transactions.updateTransactionCompletion("q-claim-monoton", QueueStatus.SUCCESS)

      const txs = await transactions.getTransactions()
      expect(txs[0].detailedStatus).toBe(QueueStatus.CANCELLED)
      expect(txs[0].status).toBe("failed")
    })

    it("monotonicity guard: late SUCCESS/FAILED after CANCELLED is a no-op on a refund row", async () => {
      const { lifecycle, transactions } = await setup()
      await lifecycle.recordPreSubmitPaylinkRow("q-refund-monoton", "op-refund-monoton", {
        action: PaylinkActionEnum.CLAIM_BACK,
        flavor: "email",
        token: sampleToken(),
        kind: "paylink-refund",
      })

      await lifecycle.cancelPreSubmitByQueueId("q-refund-monoton")
      await transactions.updateTransaction(
        (tx) => tx.detailedStatus === QueueStatus.CANCELLED,
        (tx) => {
          tx.queueId = "q-refund-monoton"
        },
      )
      await transactions.updateTransactionCompletion("q-refund-monoton", QueueStatus.FAILED)

      const txs = await transactions.getTransactions()
      expect(txs[0].detailedStatus).toBe(QueueStatus.CANCELLED)
    })

    it("backward-compat: omitting `kind` defaults to 'paylink-create'", async () => {
      const { lifecycle, transactions } = await setup()
      await lifecycle.recordPreSubmitPaylinkRow("q-default-kind", "op-default-kind", {
        action: PaylinkActionEnum.PAY,
        flavor: "email",
        token: sampleToken(),
        to: "user@example.com",
      })

      const txs = await transactions.getTransactions()
      expect(txs[0].kind).toBe("paylink-create")
    })

    it("payToEmailSecret is scrubbed when CANCELLED lands on a claim row (R10)", async () => {
      const { lifecycle, transactions } = await setup()
      await lifecycle.recordPreSubmitPaylinkRow("q-claim-scrub", "op-claim-scrub", {
        action: PaylinkActionEnum.CLAIM,
        flavor: "email",
        token: sampleToken(),
        to: "user@example.com",
        payToEmailSecret: "must-be-scrubbed",
        paylink: "https://paylink.example/abc",
        kind: "paylink-claim",
      })

      await lifecycle.cancelPreSubmitByQueueId("q-claim-scrub")

      const txs = await transactions.getTransactions()
      const ptx = txs[0] as PaylinkTransaction
      expect(ptx.payToEmailSecret).toBeUndefined()
      expect(ptx.paylink).toBeUndefined()
    })

    it("payToEmailSecret is scrubbed when CANCELLED lands on a refund row (R10)", async () => {
      const { lifecycle, transactions } = await setup()
      await lifecycle.recordPreSubmitPaylinkRow("q-refund-scrub", "op-refund-scrub", {
        action: PaylinkActionEnum.CLAIM_BACK,
        flavor: "email",
        token: sampleToken(),
        to: "user@example.com",
        payToEmailSecret: "must-be-scrubbed",
        paylink: "https://paylink.example/xyz",
        kind: "paylink-refund",
      })

      await lifecycle.cancelPreSubmitByQueueId("q-refund-scrub")

      const txs = await transactions.getTransactions()
      const ptx = txs[0] as PaylinkTransaction
      expect(ptx.payToEmailSecret).toBeUndefined()
      expect(ptx.paylink).toBeUndefined()
    })

    it("regression: transactionFactories.createTransactionObject accepts flavor='zk'", () => {
      // Would catch a future narrowing of the factory guard. The factory is the
      // boundary every paylink row crosses on read; if it ever rejects "zk"
      // again, every "zk" row in storage would silently fail to deserialize.
      const tx = createTransactionObject({
        emailPaymentAction: PaylinkActionEnum.CLAIM,
        flavor: "zk",
        timestamp: 0,
        status: "pending",
        txHash: "",
      })
      expect(tx).toBeDefined()
      expect((tx as PaylinkTransaction).flavor).toBe("zk")
    })

    it("regression: TransactionStorage.createPaylinkTransaction accepts flavor='zk'", async () => {
      // The post-submit storage writer — fourth widening site. Without this,
      // recordTransaction → createPaylinkTransaction would throw on a ZK row.
      // We seed a queue item so `createPaylinkTransaction` actually persists
      // (it short-circuits on queue miss instead of throwing).
      const { transactions } = await setup()
      const tracker = TransactionTracker.getInstance()
      const queueId = await tracker.addToQueue("zk claim post-submit", 1000)

      await expect(
        transactions.createPaylinkTransaction(
          queueId,
          VALID_TX,
          PaylinkActionEnum.CLAIM,
          "zk",
          sampleToken(),
        ),
      ).resolves.not.toThrow()

      const txs = await transactions.getTransactions()
      expect(txs).toHaveLength(1)
      expect(txs[0].flavor).toBe("zk")
    })
  })
})
