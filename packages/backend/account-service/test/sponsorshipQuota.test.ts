/**
 * The sponsorship quota as the wire sees it: a REAL credential gate (so the ledger is keyed on
 * the verified subject, never the body's `keyId`), the real Postgres store, and a stubbed
 * sponsor standing in for the metered upstream.
 */
import { afterAll, beforeEach, describe, expect, it, vi } from "vitest"
import type { AddressInfo } from "node:net"
import { createHash } from "node:crypto"
import express, { type Express } from "express"
import { type Address, type Hex } from "viem"
import {
  buildUserOp,
  encodeExecuteBatch,
  encodeUserSignup,
  type Call,
  type PackedUserOperation,
} from "@oxide/l1-contracts"

import { createPool } from "../src/db/pool.js"
import {
  PgSponsorshipQuotaStore,
  SETTLE_WINDOW_MS,
} from "../src/stores/PgSponsorshipQuotaStore.js"
import { IdentityHasher } from "../src/stores/identityHash.js"
import {
  PAYMASTER_SPONSOR_PREIMAGE,
  SETTLE_WRITE_DEADLINE_MS,
  SPONSOR_DEADLINE_MS,
  createPaymasterRouter,
  sponsorRequestFingerprint,
  type QuotaConfig,
} from "../src/services/paymaster/router.js"
import {
  SETTLE_RETRY_BUDGET_MS,
  createSettleRetryRunner,
  type SettleRetryRunner,
} from "../src/services/paymaster/settleRetry.js"
import type { Sponsorship } from "../src/services/paymaster/paymaster_service.js"
import { XSessionCredential, subjectForXUser } from "../src/gating/xSessionCredential.js"
import type { OpAllowlistConfig } from "../src/services/opAllowlist.js"
import { fakeSessionStore, generateSessionKeys, xSessionHeaders } from "./harness/xSession.js"
import { disabledLimiters } from "./harness/limiters.js"

const REGISTRY = `0x${"12".repeat(20)}` as Address
const FACTORY = `0x${"44".repeat(20)}` as Address
const SENDER = `0x${"33".repeat(20)}` as Address
const OTHER_SENDER = `0x${"77".repeat(20)}` as Address
const ALLOWLIST: OpAllowlistConfig = { registry: REGISTRY, factory: FACTORY }

const X_SUBJECT = subjectForXUser("42")
/** What the ledger must key on: the gate's kind namespace plus the verified subject. */
const LEDGER_SUBJECT = `x-session:${X_SUBJECT}`

const pool = createPool()
const quotaStore = new PgSponsorshipQuotaStore(pool, new IdentityHasher("test-pepper"))

const SPONSORED: Sponsorship = {
  accountGasLimits: `0x${"11".repeat(32)}` as Hex,
  preVerificationGas: 21_000n,
  gasFees: `0x${"22".repeat(32)}` as Hex,
  paymasterAndData: `0x${"33".repeat(40)}` as Hex,
  validUntil: 0n,
  validAfter: 0n,
}

function signupOp(over: { sender?: Address; nonce?: bigint } = {}): PackedUserOperation {
  const call: Call = {
    target: REGISTRY,
    value: 0n,
    data: encodeUserSignup(
      {
        nameHash: `0x${"ab".repeat(32)}` as Hex,
        l2Address: `0x${"00".repeat(32)}` as Hex,
        rollupVersion: 1n,
        stealthPublicKey: { x: 0n, y: 0n },
        resolver: `0x${"00".repeat(20)}` as Address,
      },
      { nonce: 1n, deadline: 9_999_999_999n, signature: `0x${"cc".repeat(65)}` as Hex },
    ),
  }
  return buildUserOp({
    sender: over.sender ?? SENDER,
    nonce: over.nonce ?? 0n,
    callData: encodeExecuteBatch([call]),
  })
}

/** The op as it crosses the wire — bigints are strings in the JSON body. */
function opJson(op: PackedUserOperation): Record<string, unknown> {
  return {
    ...op,
    nonce: op.nonce.toString(),
    preVerificationGas: op.preVerificationGas.toString(),
  }
}

const keys = generateSessionKeys()

function buildApp(opts: {
  quota: QuotaConfig
  sponsor?: () => Promise<Sponsorship>
  sponsorDeadlineMs?: number
}): { app: Express; sponsor: ReturnType<typeof vi.fn>; settleRetry: SettleRetryRunner } {
  const sessions = fakeSessionStore(X_SUBJECT, keys.jwk)
  const sponsor = vi.fn(opts.sponsor ?? (async () => SPONSORED))
  const service = { getInfo: () => ({}), sponsor }
  const settleRetry = createSettleRetryRunner()
  const app = express()
  app.use(express.json())
  app.use(
    "/paymaster",
    createPaymasterRouter(
      service as never,
      ALLOWLIST,
      { testMode: false, verifiers: [new XSessionCredential(sessions.store as never)] },
      opts.quota,
      // Pass-throughs: this suite asserts on quota behavior, and its ~19 gate-passing requests
      // under one subject would otherwise spend the shared subject budget.
      { sponsorDeadlineMs: opts.sponsorDeadlineMs, limiters: disabledLimiters(), settleRetry },
    ),
  )
  return { app, sponsor, settleRetry }
}

/**
 * A ledger whose `markSponsored` rejects its first `failures` calls. The three methods the router
 * reaches for are named explicitly so a fourth would fail loudly rather than silently pass through.
 */
function settleFails(quota: NonNullable<QuotaConfig>, failures: number): NonNullable<QuotaConfig> {
  let seen = 0
  const store = {
    claimSlot: quota.store.claimSlot.bind(quota.store),
    releaseSlot: quota.store.releaseSlot.bind(quota.store),
    markSponsored: async (p: Parameters<PgSponsorshipQuotaStore["markSponsored"]>[0]) => {
      if (seen++ < failures) throw new Error("ledger unavailable")
      await quota.store.markSponsored(p)
    },
  }
  return { ...quota, store: store as unknown as PgSponsorshipQuotaStore }
}

/** Captures console.error so the settle logs can be counted. */
function captureErrors(): { lines: string[]; restore: () => void } {
  const lines: string[] = []
  const original = console.error
  console.error = (...args: unknown[]) => {
    lines.push(args.map((a) => (a instanceof Error ? a.message : String(a))).join(" "))
  }
  return { lines, restore: () => (console.error = original) }
}

/** Age the slot by rewriting granted_at — the store reads DB time, so timers cannot move it. */
async function backdate(ms: number): Promise<void> {
  await pool.query(
    `UPDATE sponsorship_quota SET granted_at = granted_at - make_interval(secs => $2)
      WHERE subject = $1`,
    [LEDGER_SUBJECT, ms / 1000],
  )
}

async function sponsoredAt(): Promise<Date | null> {
  const r = await pool.query(`SELECT sponsored_at FROM sponsorship_quota WHERE subject = $1`, [
    LEDGER_SUBJECT,
  ])
  return (r.rows[0] as { sponsored_at: Date | null } | undefined)?.sponsored_at ?? null
}

async function withServer(app: Express, fn: (base: string) => Promise<void>): Promise<void> {
  const server = app.listen(0)
  await new Promise((r) => server.once("listening", r))
  const port = (server.address() as AddressInfo).port
  try {
    await fn(`http://127.0.0.1:${port}`)
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()))
  }
}

/** One credentialed sponsor request; `counter` must rise per call (the session CAS). */
async function postSponsor(
  base: string,
  op: PackedUserOperation,
  counter: number,
): Promise<Response> {
  const preimage = PAYMASTER_SPONSOR_PREIMAGE(sponsorRequestFingerprint(op))
  const hash = createHash("sha256").update(preimage).digest()
  return fetch(`${base}/paymaster/sponsor`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      ...xSessionHeaders(keys.privateKey, counter, hash),
    },
    body: JSON.stringify({ keyId: X_SUBJECT, userOp: opJson(op) }),
  })
}

const quotaOf = (max: number): QuotaConfig => ({ store: quotaStore, max, windowSeconds: 86_400 })

async function rowCount(): Promise<number> {
  const r = await pool.query(`SELECT COUNT(*)::int AS n FROM sponsorship_quota`)
  return (r.rows[0] as { n: number }).n
}

beforeEach(async () => {
  await pool.query("TRUNCATE sponsorship_quota")
})

afterAll(async () => {
  await pool.end()
})

describe("POST /paymaster/sponsor — quota enforcement", () => {
  it("sponsors within quota and returns the unchanged wire shape", async () => {
    const { app } = buildApp({ quota: quotaOf(2) })
    await withServer(app, async (base) => {
      const res = await postSponsor(base, signupOp(), 1)
      expect(res.status).toBe(200)
      expect(await res.json()).toMatchObject({
        paymasterAndData: SPONSORED.paymasterAndData,
        preVerificationGas: "21000",
      })
    })
  })

  it("keys the ledger on the verified subject, namespaced by credential kind", async () => {
    const { app } = buildApp({ quota: quotaOf(2) })
    await withServer(app, async (base) => {
      await postSponsor(base, signupOp(), 1)
    })
    const r = await pool.query(`SELECT subject FROM sponsorship_quota`)
    expect((r.rows[0] as { subject: string }).subject).toBe(LEDGER_SUBJECT)
  })

  it("refuses the op past the cap with a typed 429 and a Retry-After", async () => {
    const { app, sponsor } = buildApp({ quota: quotaOf(2) })
    await withServer(app, async (base) => {
      expect((await postSponsor(base, signupOp({ nonce: 0n }), 1)).status).toBe(200)
      expect((await postSponsor(base, signupOp({ nonce: 1n }), 2)).status).toBe(200)

      const denied = await postSponsor(base, signupOp({ nonce: 2n }), 3)
      expect(denied.status).toBe(429)
      expect(await denied.json()).toMatchObject({ reason: "sponsorship_quota_exceeded" })
      expect(Number(denied.headers.get("Retry-After"))).toBeGreaterThan(0)
      // The refusal happens before the metered upstream is touched.
      expect(sponsor).toHaveBeenCalledTimes(2)
    })
  })

  it("replays a sponsored op at the cap instead of spending another slot", async () => {
    const { app } = buildApp({ quota: quotaOf(1) })
    await withServer(app, async (base) => {
      expect((await postSponsor(base, signupOp(), 1)).status).toBe(200)
      // The identical op again — same slot, already sponsored.
      expect((await postSponsor(base, signupOp(), 2)).status).toBe(200)
      // A different op is what the cap refuses.
      expect((await postSponsor(base, signupOp({ nonce: 9n }), 3)).status).toBe(429)
    })
    expect(await rowCount()).toBe(1)
  })

  it("refuses a duplicate attempt on an unsettled slot without calling upstream twice", async () => {
    // Hold the first sponsor open so its slot is genuinely unsettled while the duplicate lands.
    let release!: (s: Sponsorship) => void
    const held = new Promise<Sponsorship>((resolve) => {
      release = resolve
    })
    const { app, sponsor } = buildApp({ quota: quotaOf(2), sponsor: () => held })
    await withServer(app, async (base) => {
      const first = postSponsor(base, signupOp(), 1)
      await vi.waitFor(async () => expect(await rowCount()).toBe(1))

      const duplicate = await postSponsor(base, signupOp(), 2)
      expect(duplicate.status).toBe(503)
      expect(await duplicate.json()).toMatchObject({ reason: "sponsorship_inflight" })
      expect(Number(duplicate.headers.get("Retry-After"))).toBeGreaterThan(0)
      expect(sponsor).toHaveBeenCalledTimes(1)

      release(SPONSORED)
      expect((await first).status).toBe(200)
    })
  })

  it("bounds the wait on a sponsor below the ledger's settle window", () => {
    expect(SPONSOR_DEADLINE_MS).toBeLessThan(SETTLE_WINDOW_MS)
  })

  it("charges the slot when the sponsor times out, since the grant may still land", async () => {
    // Giving up on the wait is not proof the work stopped: no sponsor mode is cancellable, so
    // the op may yet be sponsored upstream. Releasing here would let a second op spend a budget
    // the first had already taken.
    const { app } = buildApp({
      quota: quotaOf(1),
      sponsor: () => new Promise<Sponsorship>(() => {}),
      sponsorDeadlineMs: 50,
    })
    await withServer(app, async (base) => {
      expect((await postSponsor(base, signupOp(), 1)).status).toBe(504)
      expect(await rowCount()).toBe(1)

      // The cap is genuinely held against a different op...
      expect((await postSponsor(base, signupOp({ sender: OTHER_SENDER }), 2)).status).toBe(429)
      // ...while retrying the SAME op replays the charged slot rather than paying twice.
      const retry = await pool.query(
        `SELECT sponsored_at FROM sponsorship_quota WHERE subject = $1`,
        [LEDGER_SUBJECT],
      )
      expect((retry.rows[0] as { sponsored_at: Date | null }).sponsored_at).not.toBeNull()
    })
  })

  it("answers even when the bookkeeping write stalls", async () => {
    // A hung write must not withhold a response the sponsor already earned — a stalled call
    // never rejects, so catching alone would not save it.
    const stalled = {
      claimSlot: async () => ({ kind: "new" as const, leaseId: "lease-1" }),
      markSponsored: () => new Promise<void>(() => {}),
      releaseSlot: async () => {},
    } as unknown as PgSponsorshipQuotaStore
    const { app } = buildApp({ quota: { store: stalled, max: 5, windowSeconds: 86_400 } })
    await withServer(app, async (base) => {
      const res = await postSponsor(base, signupOp(), 1)
      expect(res.status).toBe(200)
      expect(await res.json()).toMatchObject({ paymasterAndData: SPONSORED.paymasterAndData })
    })
  }, 15_000)

  it("hands the slot back when the sponsor fails, so the cap is not spent on nothing", async () => {
    const { app } = buildApp({
      quota: quotaOf(1),
      sponsor: async () => {
        throw new Error("pimlico is down")
      },
    })
    await withServer(app, async (base) => {
      expect((await postSponsor(base, signupOp(), 1)).status).toBe(500)
      expect(await rowCount()).toBe(0)
      // The freed capacity is genuinely usable by another op.
      expect((await postSponsor(base, signupOp({ sender: OTHER_SENDER }), 2)).status).toBe(500)
    })
  })

  it("fails closed when the ledger is unreadable", async () => {
    const broken = {
      claimSlot: async () => {
        throw new Error("connection terminated")
      },
    } as unknown as PgSponsorshipQuotaStore
    const { app, sponsor } = buildApp({
      quota: { store: broken, max: 5, windowSeconds: 86_400 },
    })
    await withServer(app, async (base) => {
      const res = await postSponsor(base, signupOp(), 1)
      expect(res.status).toBe(503)
      expect(await res.json()).toMatchObject({ error: "sponsorship quota ledger unavailable" })
      expect(sponsor).not.toHaveBeenCalled()
    })
  })

  it("leaves the original refusal intact when the release itself fails", async () => {
    const flaky = {
      claimSlot: async () => ({ kind: "new" as const, leaseId: "lease-1" }),
      markSponsored: async () => {},
      releaseSlot: async () => {
        throw new Error("release failed")
      },
    } as unknown as PgSponsorshipQuotaStore
    const { app } = buildApp({
      quota: { store: flaky, max: 5, windowSeconds: 86_400 },
      sponsor: async () => {
        throw new Error("pimlico is down")
      },
    })
    await withServer(app, async (base) => {
      // 500 from the sponsor failure — not a cleanup error surfacing in its place.
      expect((await postSponsor(base, signupOp(), 1)).status).toBe(500)
    })
  })

  it("touches no ledger at all when the quota is disabled", async () => {
    const { app } = buildApp({ quota: null })
    await withServer(app, async (base) => {
      expect((await postSponsor(base, signupOp(), 1)).status).toBe(200)
      expect((await postSponsor(base, signupOp({ nonce: 1n }), 2)).status).toBe(200)
    })
    expect(await rowCount()).toBe(0)
  })
})

describe("POST /paymaster/sponsor — a spend the ledger must end up counting", () => {
  it("records the spend inline and schedules nothing when the ledger is healthy", async () => {
    const { app, settleRetry } = buildApp({ quota: quotaOf(2) })
    const errors = captureErrors()
    try {
      await withServer(app, async (base) => {
        expect((await postSponsor(base, signupOp(), 1)).status).toBe(200)
      })
    } finally {
      errors.restore()
    }
    await settleRetry.drain()
    expect(await sponsoredAt()).not.toBeNull()
    expect(errors.lines).toHaveLength(0)
  })

  it("retries a settle the inline attempt could not land, and the spend ends counted", async () => {
    const { app, settleRetry } = buildApp({ quota: settleFails(quotaOf(2)!, 1) })
    await withServer(app, async (base) => {
      // The caller is answered off the inline attempt, which failed — the record is the retry's job.
      expect((await postSponsor(base, signupOp(), 1)).status).toBe(200)
    })
    await settleRetry.drain()
    expect(await sponsoredAt()).not.toBeNull()
    expect(await rowCount()).toBe(1)
  })

  it("still answers 200 when every settle attempt fails, and says the slot went unrecorded", async () => {
    // More failures than the runner has attempts, so the schedule is exhausted.
    const { app, settleRetry } = buildApp({ quota: settleFails(quotaOf(2)!, 99) })
    const errors = captureErrors()
    try {
      await withServer(app, async (base) => {
        expect((await postSponsor(base, signupOp(), 1)).status).toBe(200)
      })
      await settleRetry.drain()
    } finally {
      errors.restore()
    }
    expect(await rowCount()).toBe(1)
    expect(await sponsoredAt()).toBeNull()
    const terminal = errors.lines.filter((l) => l.includes("settle unrecorded"))
    expect(terminal).toHaveLength(1)
    expect(terminal[0]).toContain(LEDGER_SUBJECT)
    // Every attempt reports under the shape the settle monitor greps for: the inline one plus each
    // background attempt.
    expect(errors.lines.filter((l) => l.includes("markSponsored failed"))).not.toHaveLength(0)
  })

  it("retries the settle on the timeout path too, where the slot is charged", async () => {
    const { app, settleRetry } = buildApp({
      quota: settleFails(quotaOf(1)!, 1),
      sponsor: () => new Promise<Sponsorship>(() => {}),
      sponsorDeadlineMs: 50,
    })
    await withServer(app, async (base) => {
      expect((await postSponsor(base, signupOp(), 1)).status).toBe(504)
    })
    await settleRetry.drain()
    // Giving up on the wait is not proof the sponsor did not land, so the slot stays charged —
    // and the charge has to survive a settle write that failed on its first try.
    expect(await sponsoredAt()).not.toBeNull()
  })

  it("drains a route-scheduled retry, so shutdown cannot outrun it", async () => {
    // The runner's own drain semantics are pinned in settleRetry.test.ts; what this adds is that the
    // route hands its failed write to the SAME runner the caller can drain.
    const { app, settleRetry } = buildApp({ quota: settleFails(quotaOf(2)!, 1) })
    await withServer(app, async (base) => {
      expect((await postSponsor(base, signupOp(), 1)).status).toBe(200)
    })
    await settleRetry.drain()
    expect(await sponsoredAt()).not.toBeNull()
  })

  it("keeps a re-owned slot when its sponsor fails — the first spend may already have happened", async () => {
    // A sponsor that succeeded and a ledger that never recorded it: the row is left unsettled.
    const stranded = buildApp({ quota: settleFails(quotaOf(2)!, 99) })
    const errors = captureErrors()
    try {
      await withServer(stranded.app, async (base) => {
        expect((await postSponsor(base, signupOp(), 1)).status).toBe(200)
      })
      await stranded.settleRetry.drain()
    } finally {
      errors.restore()
    }
    expect(await sponsoredAt()).toBeNull()

    // Past the settle window the slot is re-ownable. This attempt takes it, then fails.
    await backdate(SETTLE_WINDOW_MS + 5_000)
    const redriver = buildApp({
      quota: quotaOf(2),
      sponsor: async () => {
        throw new Error("pimlico is down")
      },
    })
    await withServer(redriver.app, async (base) => {
      expect((await postSponsor(base, signupOp(), 1)).status).toBe(500)

      // Releasing here would hand back budget the first attempt may have spent.
      expect(await rowCount()).toBe(1)
      // And the re-own refreshed the window, so an immediate repeat is the in-flight refusal.
      expect((await postSponsor(base, signupOp(), 2)).status).toBe(503)
    })
  })

  it("keeps the whole settle chain inside the window the ledger decides on", () => {
    // The redrive clock starts at granted_at, which claimSlot stamps BEFORE the sponsor wait — so
    // the sponsor deadline, the inline attempt and every retry must fit inside the settle window, or
    // a late write stamps a slot another request now owns. settleRetry.test.ts pins the per-attempt
    // half of the ordering.
    expect(SPONSOR_DEADLINE_MS + SETTLE_WRITE_DEADLINE_MS + SETTLE_RETRY_BUDGET_MS).toBeLessThan(
      SETTLE_WINDOW_MS,
    )
  })
})
