/**
 * Background retry for the sponsorship settle write.
 *
 * A sponsored op whose `sponsored_at` never lands reads as an abandoned reservation: past the
 * slot's settle window the row is re-ownable, against money that already moved. The inline attempt
 * is short so the response is not held; whatever it cannot land comes here.
 *
 * Two bounds do the work. Each attempt is deadlined ABOVE the pool's acquisition plus statement
 * budget, so a failure names the dependency instead of this wrapper. And the worst-case wall clock
 * across every attempt is `SETTLE_RETRY_BUDGET_MS`, which `loadConfig` keeps below the settle
 * window — a write landing after the row was re-owned would stamp another request's slot.
 */

import { performance } from "node:perf_hooks"

import { retryWithBackoff } from "../../../../src/retry.js"
import { ACQUIRE_TIMEOUT_MS, STATEMENT_TIMEOUT_MS } from "../../db/pool.js"
import { withDeadline } from "./deadline.js"

const RETRY_ATTEMPTS = 3
const BASE_DELAY_MS = 1_000
const MAX_DELAY_MS = 4_000

/**
 * Above acquisition + statement, which buys two things. An attempt can observe a real fault rather
 * than its own clock — and, less obviously, it is what makes the budget below a bound on the WRITE
 * and not merely on the wait. `withDeadline` leaves abandoned work running, but a query that cannot
 * acquire past `ACQUIRE_TIMEOUT_MS` and cannot run past `STATEMENT_TIMEOUT_MS` is already dead when
 * this fires, so no attempt can still be writing after the runner has moved on.
 */
export const SETTLE_ATTEMPT_DEADLINE_MS = ACQUIRE_TIMEOUT_MS + STATEMENT_TIMEOUT_MS + 1_000

/** Concurrent retries process-wide. They draw on the ledger pool during the incident that made them. */
const MAX_INFLIGHT = 32

/** How long shutdown waits. Must stay well under the tier's container stop grace. */
const DRAIN_MS = 5_000

/** Mirrors retryWithBackoff's schedule: one delay between each consecutive pair of attempts. */
function backoffTotalMs(): number {
  let total = 0
  for (let attempt = 1; attempt < RETRY_ATTEMPTS; attempt++) {
    total += Math.min(MAX_DELAY_MS, BASE_DELAY_MS * 2 ** (attempt - 1))
  }
  return total
}

/** Worst case until the final attempt returns: every attempt deadline plus every backoff. */
export const SETTLE_RETRY_BUDGET_MS = RETRY_ATTEMPTS * SETTLE_ATTEMPT_DEADLINE_MS + backoffTotalMs()

/** Refuses an attempt the budget no longer covers, rather than writing to a slot someone else owns. */
class SettleBudgetElapsed extends Error {
  constructor(elapsedMs: number) {
    super(`settle budget of ${SETTLE_RETRY_BUDGET_MS}ms elapsed after ${Math.round(elapsedMs)}ms`)
  }
}

/** Identifies the ledger row without naming a wallet — subject is stored, the account digest is not. */
export interface SettleSlotRef {
  subject: string
  nonce: bigint
}

export interface SettleRetryRunner {
  /** Take over a settle write the inline attempt could not land. Never throws. */
  schedule(write: () => Promise<void>, slot: SettleSlotRef): void
  /** Wait out what is in flight, bounded. Call before the pools end. */
  drain(): Promise<void>
}

export function createSettleRetryRunner(
  opts: { drainMs?: number; budgetMs?: number } = {},
): SettleRetryRunner {
  const drainMs = opts.drainMs ?? DRAIN_MS
  const budgetMs = opts.budgetMs ?? SETTLE_RETRY_BUDGET_MS
  const inflight = new Set<Promise<void>>()

  return {
    schedule(write, slot) {
      const ref = `${slot.subject} nonce=${slot.nonce}`
      if (inflight.size >= MAX_INFLIGHT) {
        console.error(`[paymaster/sponsor] settle unrecorded, retry capacity reached: ${ref}`)
        return
      }
      // Monotonic, and checked before every attempt: a backoff `setTimeout` guarantees a MINIMUM
      // delay, so an event-loop stall can carry a later attempt past the budget. Past it the slot
      // may already have been re-owned or reopened, and stamping it would charge someone else's
      // window — so the write must not start at all rather than start late.
      const startedAt = performance.now()
      const attempt = () =>
        retryWithBackoff(
          () => {
            const elapsed = performance.now() - startedAt
            if (elapsed > budgetMs) throw new SettleBudgetElapsed(elapsed)
            return withDeadline(write(), SETTLE_ATTEMPT_DEADLINE_MS)
          },
          {
            maxAttempts: RETRY_ATTEMPTS,
            baseDelayMs: BASE_DELAY_MS,
            maxDelayMs: MAX_DELAY_MS,
            // retryWithBackoff skips this hook on the last failure; the catch below covers it, so
            // every attempt reports once, under one shape an operator can count.
            onRetry: (err) => console.error("[paymaster/sponsor] markSponsored failed:", err),
          },
        )
      const task = attempt()
        .catch((err) => {
          const cause = err instanceof SettleBudgetElapsed ? "budget elapsed" : "retries exhausted"
          console.error("[paymaster/sponsor] markSponsored failed:", err)
          console.error(`[paymaster/sponsor] settle unrecorded, ${cause}: ${ref}`)
        })
        .finally(() => {
          inflight.delete(task)
        })
      inflight.add(task)
    },

    async drain() {
      // Re-check rather than awaiting one snapshot: a request already inside the handler can
      // schedule while this is waiting, and a snapshot would return without covering it.
      const deadline = Date.now() + drainMs
      while (inflight.size > 0 && Date.now() < deadline) {
        const all = Promise.all([...inflight]).then(() => undefined)
        // Capped, because holding SIGTERM past the container stop grace would trade a stranded row
        // for a SIGKILL plus an unclean pool close.
        await withDeadline(all, Math.max(1, deadline - Date.now())).catch(() => {})
      }
    },
  }
}
