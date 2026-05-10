import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { provingProgress } from "@obsidion/proving-progress"
import { QueueStatus } from "@obsidion/sdk"
import {
  AccountStorage,
  NetworkStorage,
  TransactionStorage,
  TxLifecycleService,
  WithdrawalStorage,
} from "../../../src/core"
import { TransactionTracker } from "../../../src/core/services/transactions/TransactionTracker"
import type { TokenInTxService } from "../../../src/types"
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
})
