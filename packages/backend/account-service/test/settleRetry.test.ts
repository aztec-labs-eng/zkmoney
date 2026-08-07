/**
 * The settle runner on its own terms — no database, no router. These pin the properties the route
 * tests cannot observe: that the schedule matches the budget it advertises, and that draining
 * covers work rather than a snapshot of it.
 */
import { describe, expect, it, vi } from "vitest"

import { backoffTotalMs, retryWithBackoff } from "../../src/retry.js"
import { ACQUIRE_TIMEOUT_MS, STATEMENT_TIMEOUT_MS } from "../src/db/pool.js"
import {
  SETTLE_ATTEMPT_DEADLINE_MS,
  SETTLE_RETRY_BUDGET_MS,
  createSettleRetryRunner,
} from "../src/services/paymaster/settleRetry.js"
import { captureErrors } from "./harness/captureErrors.js"

const SLOT = { subject: "app-attest:device-1", nonce: 7n }

/** Three attempts with 1s then 2s of backoff — the sleeps fall BETWEEN attempts, so there are two. */
const EXPECTED_BACKOFF_MS = 3_000

/** A write that rejects immediately, so elapsed time is the backoff and nothing else. */
const alwaysFails = () => Promise.reject(new Error("ledger unavailable"))

describe("settle retry runner", () => {
  it("advertises a budget that matches the schedule it actually runs", async () => {
    const runner = createSettleRetryRunner()
    const errors = captureErrors()
    const started = Date.now()
    try {
      runner.schedule(alwaysFails, SLOT)
      await runner.drain()
    } finally {
      errors.restore()
    }

    // A miscounted sleep is the trap here, so check the constant against the arithmetic AND that the
    // clock actually spent those sleeps. No upper bound: a loaded runner can only overshoot, and the
    // budget guard below is what makes overshoot safe.
    expect(SETTLE_RETRY_BUDGET_MS).toBe(3 * SETTLE_ATTEMPT_DEADLINE_MS + EXPECTED_BACKOFF_MS)
    expect(Date.now() - started).toBeGreaterThanOrEqual(EXPECTED_BACKOFF_MS - 100)
  })

  it("refuses an attempt the budget no longer covers instead of writing late", async () => {
    // The backoff is a setTimeout, which guarantees a minimum delay only — so the runner has to
    // check an absolute clock, or a stalled process resumes and stamps a slot since re-owned.
    const runner = createSettleRetryRunner({ budgetMs: 1 })
    const errors = captureErrors()
    let writes = 0
    try {
      runner.schedule(() => {
        writes += 1
        return Promise.reject(new Error("ledger unavailable"))
      }, SLOT)
      await runner.drain()
    } finally {
      errors.restore()
    }

    // The first attempt is inside the budget; every later one is refused before touching the ledger.
    expect(writes).toBe(1)
    const terminal = errors.lines.filter((l) => l.includes("settle unrecorded"))
    expect(terminal).toHaveLength(1)
    expect(terminal[0]).toContain("budget elapsed")
  })

  it("cannot leave a write running after the runner has moved on", () => {
    // withDeadline abandons work rather than cancelling it, so the budget bounds the WRITE only
    // because a query is already dead — acquisition, then statement — before the deadline fires.
    expect(SETTLE_ATTEMPT_DEADLINE_MS).toBeGreaterThan(ACQUIRE_TIMEOUT_MS + STATEMENT_TIMEOUT_MS)
  })

  it("reports each failed attempt, and the abandonment once", async () => {
    const runner = createSettleRetryRunner()
    const errors = captureErrors()
    try {
      runner.schedule(alwaysFails, SLOT)
      await runner.drain()
    } finally {
      errors.restore()
    }

    const terminal = errors.lines.filter((l) => l.includes("settle unrecorded"))
    expect(terminal).toHaveLength(1)
    expect(terminal[0]).toContain("retries exhausted")
    expect(terminal[0]).toContain(SLOT.subject)
    expect(terminal[0]).toContain("nonce=7")
    // One per attempt: retryWithBackoff's hook covers the first two, the catch covers the last.
    expect(errors.lines.filter((l) => l.includes("markSponsored failed"))).toHaveLength(3)
  })

  it("awaits an outstanding write rather than returning immediately", async () => {
    const runner = createSettleRetryRunner()
    let landed = false
    let release!: () => void
    const gate = new Promise<void>((r) => (release = r))

    runner.schedule(async () => {
      await gate
      landed = true
    }, SLOT)

    const drained = runner.drain().then(() => landed)
    expect(landed).toBe(false)
    release()
    await expect(drained).resolves.toBe(true)
  })

  it("covers a write scheduled while it is already draining", async () => {
    // A request already inside the handler can settle after shutdown began; draining a one-shot
    // snapshot would return without it.
    const runner = createSettleRetryRunner()
    let second = false
    let release!: () => void
    const gate = new Promise<void>((r) => (release = r))

    runner.schedule(async () => {
      await gate
      runner.schedule(async () => {
        second = true
      }, SLOT)
    }, SLOT)

    const drained = runner.drain()
    release()
    await drained
    expect(second).toBe(true)
  })

  it("gives up at its cap instead of holding shutdown on a stalled write", async () => {
    const runner = createSettleRetryRunner({ drainMs: 150 })
    let release!: () => void
    const stalled = new Promise<void>((r) => (release = r))

    try {
      runner.schedule(() => stalled, SLOT)
      const started = Date.now()
      await runner.drain()
      expect(Date.now() - started).toBeGreaterThanOrEqual(140)
    } finally {
      // Left pending, its attempt timer would outlive this test and log into the next one.
      release()
    }
  })

  it("refuses to queue past its concurrency ceiling, and says so", async () => {
    // Retries draw on the ledger pool during the incident that produced them, so the fan-out is
    // bounded rather than one live retry per stranded request.
    const runner = createSettleRetryRunner({ drainMs: 50 })
    const errors = captureErrors()
    const releases: Array<() => void> = []
    try {
      for (let i = 0; i < 40; i++) {
        const stalled = new Promise<void>((r) => releases.push(r))
        runner.schedule(() => stalled, { subject: `s-${i}`, nonce: 0n })
      }
      await runner.drain()
    } finally {
      releases.forEach((r) => r())
      errors.restore()
    }

    expect(errors.lines.filter((l) => l.includes("retry capacity reached")).length).toBeGreaterThan(
      0,
    )
  })
})

describe("backoffTotalMs", () => {
  it("matches the delays retryWithBackoff actually emits, and pins the default total", async () => {
    vi.useFakeTimers()
    try {
      const emitted: number[] = []
      const run = retryWithBackoff(() => Promise.reject(new Error("down")), {
        onRetry: (_err, _attempt, nextDelayMs) => emitted.push(nextDelayMs),
      }).catch(() => undefined)
      await vi.runAllTimersAsync()
      await run
      // Helper against real behaviour — a pin of the helper against its own constants would be
      // tautological the moment they share a source.
      expect(emitted.reduce((a, b) => a + b, 0)).toBe(backoffTotalMs())
      // Retune tripwire, not an enforced bound: email-registry's jwk-cron budgets its EventBridge
      // window around the no-options schedule, so a changed default means re-checking that cron.
      expect(backoffTotalMs()).toBe(302_000)
    } finally {
      vi.useRealTimers()
    }
  })

  it("derives the settle budget from the same schedule the runner walks", () => {
    expect(SETTLE_RETRY_BUDGET_MS).toBe(3 * SETTLE_ATTEMPT_DEADLINE_MS + 3_000)
  })
})
