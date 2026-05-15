import { describe, expect, it, vi } from "vitest"

import {
  PendingCoordinationLoop,
  type AttemptOutcome,
  type OperationsAdapter,
} from "../../../src/core/services/coordination"

// ---------------------------------------------------------------------------
// Test record + adapter helpers
//
// Every test uses a tiny in-memory record shape (`TestRecord`) and a spy
// adapter. The shape carries the fields the loop's algorithm actually
// consults (attempts, expiresAt) plus a `key` that doubles as identity.
// ---------------------------------------------------------------------------

interface TestRecord {
  key: string
  attempts: number
  expiresAt: number
  // Mirror of what the adapter "persists" — assertable from tests.
  status: "pending" | "done" | "gave-up" | "retry-error" | "retry-check-back"
  lastError?: string
  lastReason?: string
}

type TestReason = "expired" | "exhausted" | "tx-dropped" | "skipped" | "claim_invalid"

interface MakeAdapterOpts {
  /** When provided, overrides isExpired's default behavior (`record.expiresAt <= now`). */
  isExpired?: (record: TestRecord, now: number) => boolean
}

function makeRecord(overrides: Partial<TestRecord> = {}): TestRecord {
  return {
    key: "rec-1",
    attempts: 0,
    expiresAt: Number.MAX_SAFE_INTEGER,
    status: "pending",
    ...overrides,
  }
}

function makeAdapter(opts: MakeAdapterOpts = {}) {
  // The adapter mutates records in place — the test harness can then
  // assert on the same object reference rather than chasing identity.
  const isExpired =
    opts.isExpired ?? ((r: TestRecord, now: number) => r.expiresAt <= now)
  const adapter: OperationsAdapter<TestRecord, TestReason> = {
    isExpired,
    attemptsOf: (r) => r.attempts,
    getKey: (r) => r.key,
    markDone: vi.fn(async (r: TestRecord) => {
      r.status = "done"
    }),
    markGaveUp: vi.fn(async (r: TestRecord, reason: TestReason) => {
      r.status = "gave-up"
      r.lastReason = reason
    }),
    markRetryError: vi.fn(
      async (r: TestRecord, error: string | undefined) => {
        r.status = "retry-error"
        r.attempts += 1
        r.lastError = error
      },
    ),
    markRetryCheckBack: vi.fn(async (r: TestRecord) => {
      r.status = "retry-check-back"
    }),
  }
  return adapter
}

function makeLoop(
  attempt: (input: TestRecord) => Promise<AttemptOutcome<TestReason>>,
  options: Partial<{
    adapter: OperationsAdapter<TestRecord, TestReason>
    retryLimit: number
    isTerminalForKey: (key: string) => Promise<boolean>
    now: () => number
    reasons: { expired?: TestReason; exhausted?: TestReason; terminal?: TestReason }
  }> = {},
) {
  const adapter = options.adapter ?? makeAdapter()
  const loop = new PendingCoordinationLoop<TestRecord, TestReason>({
    attempt,
    operations: adapter,
    reasons: options.reasons ?? {
      expired: "expired",
      exhausted: "exhausted",
      terminal: "tx-dropped",
    },
    retryLimit: options.retryLimit,
    isTerminalForKey: options.isTerminalForKey,
    now: options.now,
    label: "TestLoop",
  })
  return { loop, adapter }
}

// ---------------------------------------------------------------------------
// Happy paths
// ---------------------------------------------------------------------------

describe("PendingCoordinationLoop.processBatch", () => {
  describe("happy paths", () => {
    it("counts a 3-record batch where every attempt returns done", async () => {
      const records = [
        makeRecord({ key: "a" }),
        makeRecord({ key: "b" }),
        makeRecord({ key: "c" }),
      ]
      const { loop, adapter } = makeLoop(async () => ({ kind: "done" }))

      const result = await loop.processBatch(records)

      expect(result).toEqual({ done: 3, retried: 0, gaveUp: 0 })
      expect(adapter.markDone).toHaveBeenCalledTimes(3)
      expect(adapter.markRetryError).not.toHaveBeenCalled()
      expect(adapter.markGaveUp).not.toHaveBeenCalled()
      expect(records.map((r) => r.status)).toEqual(["done", "done", "done"])
    })

    it("counts a mixed batch (1 done, 1 retry-error, 1 gave-up)", async () => {
      const records = [
        makeRecord({ key: "a" }),
        makeRecord({ key: "b" }),
        makeRecord({ key: "c" }),
      ]
      const outcomes: Record<string, AttemptOutcome<TestReason>> = {
        a: { kind: "done" },
        b: { kind: "retry-error", error: "transient" },
        c: { kind: "gave-up", reason: "skipped" },
      }
      const { loop, adapter } = makeLoop(async (r) => outcomes[r.key])

      const result = await loop.processBatch(records)

      expect(result).toEqual({ done: 1, retried: 1, gaveUp: 1 })
      expect(records[0].status).toBe("done")
      expect(records[1].status).toBe("retry-error")
      expect(records[1].lastError).toBe("transient")
      expect(records[2].status).toBe("gave-up")
      expect(records[2].lastReason).toBe("skipped")
      expect(adapter.markDone).toHaveBeenCalledTimes(1)
      expect(adapter.markRetryError).toHaveBeenCalledTimes(1)
      expect(adapter.markGaveUp).toHaveBeenCalledTimes(1)
    })

    it("returns zeroes for an empty batch and does not invoke the attempt callback", async () => {
      const attempt = vi.fn(async () => ({ kind: "done" }) as AttemptOutcome<TestReason>)
      const { loop } = makeLoop(attempt)

      const result = await loop.processBatch([])

      expect(result).toEqual({ done: 0, retried: 0, gaveUp: 0 })
      expect(attempt).not.toHaveBeenCalled()
    })
  })

  // -------------------------------------------------------------------------
  // TTL check
  // -------------------------------------------------------------------------

  describe("TTL check", () => {
    it("terminalizes records whose expiresAt has elapsed without calling attempt", async () => {
      const records = [makeRecord({ key: "a", expiresAt: 100 })]
      const attempt = vi.fn(async () => ({ kind: "done" }) as AttemptOutcome<TestReason>)
      const { loop, adapter } = makeLoop(attempt, { now: () => 200 })

      const result = await loop.processBatch(records)

      expect(result).toEqual({ done: 0, retried: 0, gaveUp: 1 })
      expect(attempt).not.toHaveBeenCalled()
      expect(adapter.markGaveUp).toHaveBeenCalledWith(records[0], "expired")
      expect(records[0].lastReason).toBe("expired")
    })

    it("skips TTL terminalization when isExpired always returns false (broadcast-queue mode)", async () => {
      const records = [makeRecord({ key: "a", expiresAt: 100 })]
      const adapter = makeAdapter({ isExpired: () => false })
      const { loop } = makeLoop(async () => ({ kind: "done" }), {
        adapter,
        now: () => 99999,
      })

      const result = await loop.processBatch(records)

      expect(result).toEqual({ done: 1, retried: 0, gaveUp: 0 })
      expect(adapter.markGaveUp).not.toHaveBeenCalled()
    })

    it("throws when the TTL check fires but reasons.expired is unset", async () => {
      const records = [makeRecord({ key: "a", expiresAt: 100 })]
      const { loop } = makeLoop(async () => ({ kind: "done" }), {
        now: () => 200,
        reasons: {}, // no expired reason configured
      })

      await expect(loop.processBatch(records)).rejects.toThrow(
        /reasons\.expired was not configured/,
      )
    })
  })

  // -------------------------------------------------------------------------
  // Retry-cap check
  // -------------------------------------------------------------------------

  describe("retry-cap check", () => {
    it("terminalizes when attemptsOf >= retryLimit before any attempt", async () => {
      const records = [makeRecord({ key: "a", attempts: 3 })]
      const attempt = vi.fn(async () => ({ kind: "done" }) as AttemptOutcome<TestReason>)
      const { loop, adapter } = makeLoop(attempt, { retryLimit: 3 })

      const result = await loop.processBatch(records)

      expect(result).toEqual({ done: 0, retried: 0, gaveUp: 1 })
      expect(attempt).not.toHaveBeenCalled()
      expect(adapter.markGaveUp).toHaveBeenCalledWith(records[0], "exhausted")
    })

    it("terminalizes after a retry-error that crosses the cap (post-attempt)", async () => {
      const records = [makeRecord({ key: "a", attempts: 2 })]
      const { loop, adapter } = makeLoop(
        async () => ({ kind: "retry-error", error: "boom" }),
        { retryLimit: 3 },
      )

      const result = await loop.processBatch(records)

      expect(result).toEqual({ done: 0, retried: 0, gaveUp: 1 })
      expect(adapter.markGaveUp).toHaveBeenCalledWith(records[0], "exhausted")
      // Cap-cross terminalizes directly via markGaveUp; markRetryError is NOT called.
      expect(adapter.markRetryError).not.toHaveBeenCalled()
    })

    it("records retry-error normally when attempts has not yet crossed the cap", async () => {
      const records = [makeRecord({ key: "a", attempts: 0 })]
      const { loop, adapter } = makeLoop(
        async () => ({ kind: "retry-error", error: "boom" }),
        { retryLimit: 3 },
      )

      const result = await loop.processBatch(records)

      expect(result).toEqual({ done: 0, retried: 1, gaveUp: 0 })
      expect(adapter.markRetryError).toHaveBeenCalledWith(records[0], "boom")
      expect(records[0].attempts).toBe(1) // adapter incremented
    })

    it("never terminalizes via retry-cap when retryLimit is omitted (broadcast-queue mode)", async () => {
      const records = [makeRecord({ key: "a", attempts: 100 })]
      const { loop, adapter } = makeLoop(
        async () => ({ kind: "retry-error", error: "boom" }),
        {}, // no retryLimit
      )

      const result = await loop.processBatch(records)

      expect(result).toEqual({ done: 0, retried: 1, gaveUp: 0 })
      expect(adapter.markRetryError).toHaveBeenCalledTimes(1)
      expect(adapter.markGaveUp).not.toHaveBeenCalled()
    })

    it("counts retry-check-back as retried but never increments attempts", async () => {
      const records = [makeRecord({ key: "a", attempts: 2 })]
      const { loop, adapter } = makeLoop(
        async () => ({ kind: "retry-check-back" }),
        { retryLimit: 3 },
      )

      const result = await loop.processBatch(records)

      expect(result).toEqual({ done: 0, retried: 1, gaveUp: 0 })
      expect(adapter.markRetryCheckBack).toHaveBeenCalledWith(records[0])
      expect(adapter.markRetryError).not.toHaveBeenCalled()
      expect(adapter.markGaveUp).not.toHaveBeenCalled()
      // Critically: attempts unchanged.
      expect(records[0].attempts).toBe(2)
    })

    it("processes retry-check-back forever when retryLimit is set; only TTL or terminal-key terminalize it", async () => {
      const records = [makeRecord({ key: "a", attempts: 0 })]
      const { loop, adapter } = makeLoop(
        async () => ({ kind: "retry-check-back" }),
        { retryLimit: 3 },
      )

      // 5 batches in a row — never crosses the cap.
      for (let i = 0; i < 5; i++) {
        await loop.processBatch(records)
      }

      expect(records[0].attempts).toBe(0)
      expect(records[0].status).toBe("retry-check-back")
      expect(adapter.markGaveUp).not.toHaveBeenCalled()
      expect(adapter.markRetryCheckBack).toHaveBeenCalledTimes(5)
    })
  })

  // -------------------------------------------------------------------------
  // isTerminalForKey oracle
  // -------------------------------------------------------------------------

  describe("isTerminalForKey oracle", () => {
    it("terminalizes when isTerminalForKey returns true; attempt is not called", async () => {
      const records = [makeRecord({ key: "a" })]
      const attempt = vi.fn(async () => ({ kind: "done" }) as AttemptOutcome<TestReason>)
      const { loop, adapter } = makeLoop(attempt, {
        isTerminalForKey: async () => true,
      })

      const result = await loop.processBatch(records)

      expect(result).toEqual({ done: 0, retried: 0, gaveUp: 1 })
      expect(attempt).not.toHaveBeenCalled()
      expect(adapter.markGaveUp).toHaveBeenCalledWith(records[0], "tx-dropped")
    })

    it("keeps record pending and still calls attempt when oracle throws", async () => {
      const records = [makeRecord({ key: "a" })]
      const attempt = vi.fn(async () => ({ kind: "done" }) as AttemptOutcome<TestReason>)
      const warn = vi.spyOn(console, "warn").mockImplementation(() => {})
      const { loop, adapter } = makeLoop(attempt, {
        isTerminalForKey: async () => {
          throw new Error("rpc down")
        },
      })

      const result = await loop.processBatch(records)

      expect(result).toEqual({ done: 1, retried: 0, gaveUp: 0 })
      expect(attempt).toHaveBeenCalledTimes(1)
      expect(adapter.markDone).toHaveBeenCalledTimes(1)
      expect(warn).toHaveBeenCalled()
      warn.mockRestore()
    })

    it("throws when oracle fires but reasons.terminal is unset", async () => {
      const records = [makeRecord({ key: "a" })]
      const { loop } = makeLoop(async () => ({ kind: "done" }), {
        isTerminalForKey: async () => true,
        reasons: { expired: "expired", exhausted: "exhausted" }, // no terminal
      })

      await expect(loop.processBatch(records)).rejects.toThrow(
        /reasons\.terminal was not configured/,
      )
    })
  })

  // -------------------------------------------------------------------------
  // Defensive throw handling
  // -------------------------------------------------------------------------

  describe("attempt callback exceptions", () => {
    it("treats a thrown attempt as retry-error with the caught message", async () => {
      const records = [makeRecord({ key: "a", attempts: 0 })]
      const { loop, adapter } = makeLoop(async () => {
        throw new Error("network blip")
      })

      const result = await loop.processBatch(records)

      expect(result).toEqual({ done: 0, retried: 1, gaveUp: 0 })
      expect(adapter.markRetryError).toHaveBeenCalledWith(records[0], "network blip")
      expect(records[0].attempts).toBe(1)
    })

    it("treats a thrown non-Error as retry-error with String(err)", async () => {
      const records = [makeRecord({ key: "a" })]
      const { loop, adapter } = makeLoop(async () => {
        // eslint-disable-next-line @typescript-eslint/no-throw-literal
        throw "raw string"
      })

      await loop.processBatch(records)

      expect(adapter.markRetryError).toHaveBeenCalledWith(records[0], "raw string")
    })

    it("a thrown attempt that crosses the cap terminalizes via exhausted", async () => {
      const records = [makeRecord({ key: "a", attempts: 2 })]
      const { loop, adapter } = makeLoop(
        async () => {
          throw new Error("boom")
        },
        { retryLimit: 3 },
      )

      const result = await loop.processBatch(records)

      expect(result).toEqual({ done: 0, retried: 0, gaveUp: 1 })
      expect(adapter.markGaveUp).toHaveBeenCalledWith(records[0], "exhausted")
    })
  })

  // -------------------------------------------------------------------------
  // Cancellation
  // -------------------------------------------------------------------------

  describe("isCancelled", () => {
    it("returns immediately when isCancelled flips true mid-batch", async () => {
      const records = [
        makeRecord({ key: "a" }),
        makeRecord({ key: "b" }),
        makeRecord({ key: "c" }),
      ]
      let processed = 0
      const attempt = vi.fn(async () => {
        processed += 1
        return { kind: "done" } as AttemptOutcome<TestReason>
      })
      const { loop, adapter } = makeLoop(attempt)

      // Cancel after the second record is processed.
      const isCancelled = () => processed >= 2

      const result = await loop.processBatch(records, { isCancelled })

      expect(processed).toBe(2)
      expect(result).toEqual({ done: 2, retried: 0, gaveUp: 0, cancelled: 1 })
      expect(records[0].status).toBe("done")
      expect(records[1].status).toBe("done")
      expect(records[2].status).toBe("pending") // never touched
      expect(adapter.markDone).toHaveBeenCalledTimes(2)
    })

    it("processes the entire batch when isCancelled is omitted", async () => {
      const records = [makeRecord({ key: "a" }), makeRecord({ key: "b" })]
      const { loop } = makeLoop(async () => ({ kind: "done" }))

      const result = await loop.processBatch(records)

      expect(result).toEqual({ done: 2, retried: 0, gaveUp: 0 })
      expect(result.cancelled).toBeUndefined()
    })

    it("does not set cancelled when isCancelled returns true after the last record", async () => {
      const records = [makeRecord({ key: "a" }), makeRecord({ key: "b" })]
      let processed = 0
      const attempt = vi.fn(async () => {
        processed += 1
        return { kind: "done" } as AttemptOutcome<TestReason>
      })
      const { loop } = makeLoop(attempt)
      // Returns true only after both records have been processed.
      const isCancelled = () => processed >= 2

      const result = await loop.processBatch(records, { isCancelled })

      // The cancellation check fires BEFORE the next record. After the
      // second record, the loop exits the for-loop normally; no cancelled
      // count is reported because there were no remaining records.
      expect(result.cancelled).toBeUndefined()
      expect(result).toEqual({ done: 2, retried: 0, gaveUp: 0 })
    })
  })

  // -------------------------------------------------------------------------
  // Snapshot semantics + projection
  // -------------------------------------------------------------------------

  describe("snapshot and projection", () => {
    it("does not re-list mid-batch — mutating other records during one attempt does not change iteration", async () => {
      const records = [
        makeRecord({ key: "a" }),
        makeRecord({ key: "b" }),
      ]
      // The "snapshot" the loop walks is the array we hand it; we mutate
      // records[1]'s status mid-loop and assert it's still visited.
      const attempt = vi.fn(async (input: TestRecord) => {
        if (input.key === "a") {
          // Sneakily flip B's status. The loop still calls processOne for B.
          records[1].status = "done"
        }
        return { kind: "done" } as AttemptOutcome<TestReason>
      })
      const { loop, adapter } = makeLoop(attempt)

      const result = await loop.processBatch(records)

      expect(result.done).toBe(2)
      expect(adapter.markDone).toHaveBeenCalledTimes(2)
    })

    it("uses projectInput when supplied to narrow what the attempt callback sees", async () => {
      interface Narrow {
        keyOnly: string
      }
      const records = [makeRecord({ key: "a" })]
      const attempt = vi.fn(async (input: Narrow) => {
        expect(input).toEqual({ keyOnly: "a" })
        return { kind: "done" } as AttemptOutcome<TestReason>
      })
      const adapter: OperationsAdapter<TestRecord, TestReason, Narrow> = {
        ...makeAdapter(),
        projectInput: (r) => ({ keyOnly: r.key }),
      }
      const loop = new PendingCoordinationLoop<TestRecord, TestReason, Narrow>({
        attempt,
        operations: adapter,
        reasons: { expired: "expired", exhausted: "exhausted" },
      })

      await loop.processBatch(records)

      expect(attempt).toHaveBeenCalledTimes(1)
    })

    it("passes the record through unchanged when projectInput is omitted (TInput = TRecord default)", async () => {
      const records = [makeRecord({ key: "a" })]
      const attempt = vi.fn(async (input: TestRecord) => {
        expect(input).toBe(records[0]) // identity
        return { kind: "done" } as AttemptOutcome<TestReason>
      })
      const { loop } = makeLoop(attempt)

      await loop.processBatch(records)

      expect(attempt).toHaveBeenCalledTimes(1)
    })
  })

  // -------------------------------------------------------------------------
  // Adapter call ordering / no @aztec import
  // -------------------------------------------------------------------------

  describe("integration smoke", () => {
    it("markRetryError receives the latest error string from a failed attempt", async () => {
      const records = [makeRecord({ key: "a" })]
      const { loop, adapter } = makeLoop(async () => ({
        kind: "retry-error",
        error: "very specific error",
      }))

      await loop.processBatch(records)

      expect(adapter.markRetryError).toHaveBeenCalledWith(
        records[0],
        "very specific error",
      )
    })

    it("does not invoke any adapter mutation when isCancelled is true at the very start", async () => {
      const records = [makeRecord({ key: "a" })]
      const { loop, adapter } = makeLoop(
        async () => ({ kind: "done" }) as AttemptOutcome<TestReason>,
      )

      const result = await loop.processBatch(records, {
        isCancelled: () => true,
      })

      expect(result).toEqual({ done: 0, retried: 0, gaveUp: 0, cancelled: 1 })
      expect(adapter.markDone).not.toHaveBeenCalled()
      expect(adapter.markGaveUp).not.toHaveBeenCalled()
      expect(adapter.markRetryError).not.toHaveBeenCalled()
      expect(adapter.markRetryCheckBack).not.toHaveBeenCalled()
    })
  })
})
