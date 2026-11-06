import {
  bridgeInReported,
  bridgeInSentAs,
  isBridgeInPending,
  memoryStore,
  readBridgeIn,
  task,
  within,
  type BridgeInProvider,
  type BridgeInRecord,
  type OriginChain,
  type ReadonlyStore,
  type Task,
} from "@obsidion/front-core"

/** A request payment bridged from this page, and the provider that quoted it. */
export interface PaymentBridgeIn {
  record: BridgeInRecord
  provider: BridgeInProvider
}

/**
 * The bridge-ins this page sent to pay someone else's deposit address. The payer's own stores
 * never see their fill, so they live in session memory only: a reload forgets them.
 */
export interface PaymentBridgeIns {
  readonly list: ReadonlyStore<readonly PaymentBridgeIn[]>
  /** Follows `record`; a hash already followed is kept as it is. */
  add(record: BridgeInRecord, provider: BridgeInProvider): void
  /** Replaces `record` with `next`; a record already replaced is left alone. */
  revise(record: BridgeInRecord, next: BridgeInRecord): void
}

export function createPaymentBridgeIns(): PaymentBridgeIns {
  const list = memoryStore<readonly PaymentBridgeIn[]>([])
  return {
    list: list.readonly,
    add(record, provider) {
      const all = list.get()
      if (all.some((p) => bridgeInSentAs(p.record, record.originTxHash))) return
      list.set([...all, { record, provider }])
    },
    revise(record, next) {
      const all = list.get()
      if (!all.some((p) => p.record === record)) return
      list.set(all.map((p) => (p.record === record ? { ...p, record: next } : p)))
    },
  }
}

/**
 * Reads every pending payment's bridge status every 10 s, and every minute while hidden, until it
 * ends. Woken on each change to the store, so a new payment or a changed status reads at once. A
 * pass where every read failed backs off.
 */
export function paymentBridgeInTracker({
  store,
  origin,
  now = Date.now,
}: {
  store: PaymentBridgeIns
  origin: OriginChain
  now?: () => number
}): Task {
  return task("paymentBridgeInTracker", {
    needs: {},
    every: 10_000,
    whenHidden: 60_000,
    backoff: { baseMs: 10_000, maxMs: 300_000 },
    async run({ signal }) {
      const pending = store.list.get().filter((p) => isBridgeInPending(p.record))
      if (!pending.length) return
      const reads = await within(
        Promise.allSettled(
          pending.map(async ({ record, provider }) => {
            const read = await readBridgeIn(record, { provider, origin })
            if (signal.aborted) return
            const next = bridgeInReported(read.record, read.status, now()) ?? read.record
            if (next !== record) store.revise(record, next)
          }),
        ),
        "payment bridge-in pass",
        { signal },
      )
      const failed = reads.filter((r): r is PromiseRejectedResult => r.status === "rejected")
      for (const { reason } of failed)
        console.warn("[paymentBridgeInTracker] status read failed:", reason)
      if (failed.length === reads.length) throw failed[0].reason
    },
  })
}
