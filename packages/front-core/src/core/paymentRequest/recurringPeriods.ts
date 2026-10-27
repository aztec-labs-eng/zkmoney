/**
 * Turns each due period of a stored recurring request into an ordinary `PaymentRequest` row with
 * the period's derived id. Both sides do this locally: the payee's rows let the fulfillment
 * reconciler join each period's payment, and the payer's rows are the reminders.
 */
import { recurringPeriodRequestId } from "@obsidion/sdk"
import type {
  RecurringRequest,
  RecurringRequestStorage,
} from "../storages/RecurringRequestStorage.js"
import type { PaymentRequest, RequestStorage } from "../storages/RequestStorage.js"
import { duePeriodCount, periodDueAt } from "./recurringSchedule.js"

/** Period `index` of `series` as a pending request row. */
export function recurringPeriodRow(series: RecurringRequest, index: number): PaymentRequest {
  return {
    id: recurringPeriodRequestId(series.id, index),
    contactTag: series.contactTag,
    amount: series.amount,
    asset: series.asset,
    direction: series.direction,
    status: "pending",
    createdAt: periodDueAt(series, index),
    kind: "contact",
    tokenAddress: series.tokenAddress,
    amountAtomic: series.amountAtomic,
    tokenDecimals: series.tokenDecimals,
    networkId: series.networkId,
    ...(series.note !== undefined && { note: series.note }),
    seriesId: series.id,
    periodIndex: index,
  }
}

/**
 * Periods of `series` that are due at `now`. The payee requests from the start; the payer owes only
 * once subscribed. A stopped series requests nothing that fell due after it stopped.
 */
export function duePeriodRows(series: RecurringRequest, now: number): PaymentRequest[] {
  if (series.direction === "incoming" && series.subscribedAt === undefined) return []
  const until = series.stoppedAt !== undefined ? Math.min(now, series.stoppedAt) : now
  const rows: PaymentRequest[] = []
  for (let i = 0; i < duePeriodCount(series, until); i++) rows.push(recurringPeriodRow(series, i))
  return rows
}

/** Stores every due period row not already stored; returns the rows it added. */
export async function materializeDuePeriods(
  series: Pick<RecurringRequestStorage, "list">,
  requests: Pick<RequestStorage, "addIfAbsent">,
  now: number,
): Promise<PaymentRequest[]> {
  const added: PaymentRequest[] = []
  for (const s of await series.list()) {
    for (const row of duePeriodRows(s, now)) {
      if ((await requests.addIfAbsent(row)).inserted) added.push(row)
    }
  }
  return added
}

/** How often the scheduler looks for newly due periods while the wallet is open. */
export const RECURRING_SCHEDULER_INTERVAL_MS = 15 * 60 * 1000

/**
 * Materializes due periods at start, on every series change, and on a timer. `onDue` hears each
 * newly stored row. Returns the stop function.
 */
export function startRecurringRequestScheduler(opts: {
  series: Pick<RecurringRequestStorage, "list" | "subscribe">
  requests: Pick<RequestStorage, "addIfAbsent">
  onDue?: (row: PaymentRequest) => void
  now?: () => number
  intervalMs?: number
}): () => void {
  const now = opts.now ?? Date.now
  let running = false
  let dirty = false
  const run = (): void => {
    if (running) {
      dirty = true
      return
    }
    running = true
    void materializeDuePeriods(opts.series, opts.requests, now())
      .then((rows) => rows.forEach((row) => opts.onDue?.(row)))
      .catch((err) => console.warn("[recurringRequests] materialize failed:", err))
      .finally(() => {
        running = false
        if (dirty) {
          dirty = false
          run()
        }
      })
  }
  const unsubscribe = opts.series.subscribe(run)
  const timer = setInterval(run, opts.intervalMs ?? RECURRING_SCHEDULER_INTERVAL_MS)
  run()
  return () => {
    unsubscribe()
    clearInterval(timer)
  }
}
