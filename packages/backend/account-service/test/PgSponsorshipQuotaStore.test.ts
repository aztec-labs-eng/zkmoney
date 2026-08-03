import { afterAll, beforeEach, describe, expect, it } from "vitest"
import type { Address } from "viem"

import { createPool } from "../src/db/pool.js"
import {
  PgSponsorshipQuotaStore,
  SETTLE_WINDOW_MS,
  type ClaimSlotParams,
} from "../src/stores/PgSponsorshipQuotaStore.js"

const pool = createPool()
const store = new PgSponsorshipQuotaStore(pool)

const SUBJECT = "app-attest:device-1"
const OTHER_SUBJECT = "x-session:x_abc"
const ACCOUNT_A = ("0x" + "aa".repeat(20)) as Address
const ACCOUNT_B = ("0x" + "bb".repeat(20)) as Address
const WINDOW = 86_400

function params(over: Partial<ClaimSlotParams> = {}): ClaimSlotParams {
  return { subject: SUBJECT, account: ACCOUNT_A, nonce: 0n, windowSeconds: WINDOW, max: 5, ...over }
}

/** Age a slot by rewriting its granted_at — the store reads DB time, so timers can't move it. */
async function backdate(p: Pick<ClaimSlotParams, "subject" | "account" | "nonce">, ms: number) {
  await pool.query(
    `UPDATE sponsorship_quota SET granted_at = granted_at - make_interval(secs => $4)
      WHERE subject = $1 AND account = $2 AND nonce = $3`,
    [p.subject, Buffer.from(p.account.slice(2), "hex"), p.nonce.toString(), ms / 1000],
  )
}

async function countRows(subject = SUBJECT): Promise<number> {
  const r = await pool.query(`SELECT COUNT(*)::int AS n FROM sponsorship_quota WHERE subject = $1`, [
    subject,
  ])
  return (r.rows[0] as { n: number }).n
}

beforeEach(async () => {
  await pool.query("TRUNCATE sponsorship_quota")
})

afterAll(async () => {
  await pool.end()
})

describe("PgSponsorshipQuotaStore — slot accounting", () => {
  it("admits up to max distinct slots and denies the next with a positive Retry-After", async () => {
    for (let nonce = 0; nonce < 5; nonce++) {
      const r = await store.claimSlot(params({ nonce: BigInt(nonce) }))
      expect(r.kind).toBe("new")
    }
    const denied = await store.claimSlot(params({ nonce: 5n }))
    expect(denied.kind).toBe("denied")
    if (denied.kind !== "denied") throw new Error("unreachable")
    expect(denied.retryAfterSec).toBeGreaterThan(0)
    expect(denied.retryAfterSec).toBeLessThanOrEqual(WINDOW)
  })

  it("replays a sponsored slot without consuming another", async () => {
    const first = await store.claimSlot(params({ max: 1 }))
    expect(first.kind).toBe("new")
    await store.markSponsored(params())

    const again = await store.claimSlot(params({ max: 1 }))
    expect(again.kind).toBe("replay")
    expect(await countRows()).toBe(1)
  })

  it("treats a different nonce on the same account as new spend, not a replay", async () => {
    await store.claimSlot(params({ nonce: 0n }))
    await store.markSponsored(params({ nonce: 0n }))

    const next = await store.claimSlot(params({ nonce: 1n }))
    expect(next.kind).toBe("new")
    expect(await countRows()).toBe(2)
  })

  it("keeps subjects independent", async () => {
    await store.claimSlot(params({ max: 1 }))
    const other = await store.claimSlot(params({ subject: OTHER_SUBJECT, max: 1 }))
    expect(other.kind).toBe("new")
  })

  it("ages a slot out of the window so the subject can claim again", async () => {
    await store.claimSlot(params({ max: 1 }))
    await store.markSponsored(params())
    await backdate(params(), (WINDOW + 60) * 1000)

    const fresh = await store.claimSlot(params({ account: ACCOUNT_B, max: 1 }))
    expect(fresh.kind).toBe("new")
  })

  it("derives Retry-After from the oldest in-window slot", async () => {
    await store.claimSlot(params({ nonce: 0n, max: 2 }))
    await store.claimSlot(params({ nonce: 1n, max: 2 }))
    // Age the first slot most of the way through the window.
    await backdate(params({ nonce: 0n }), (WINDOW - 120) * 1000)

    const denied = await store.claimSlot(params({ nonce: 2n, max: 2 }))
    expect(denied.kind).toBe("denied")
    if (denied.kind !== "denied") throw new Error("unreachable")
    // The oldest slot expires in ~120s; the younger one is a whole window away.
    expect(denied.retryAfterSec).toBeLessThanOrEqual(130)
  })
})

describe("PgSponsorshipQuotaStore — settle lifecycle", () => {
  it("refuses a same-slot attempt while the first is unsettled", async () => {
    const first = await store.claimSlot(params())
    expect(first.kind).toBe("new")

    const second = await store.claimSlot(params())
    expect(second.kind).toBe("inflight")
    if (second.kind !== "inflight") throw new Error("unreachable")
    expect(second.retryAfterSec).toBeGreaterThan(0)
  })

  it("re-owns an abandoned slot once its settle window lapses", async () => {
    const first = await store.claimSlot(params())
    if (first.kind !== "new") throw new Error("expected new")
    await backdate(params(), SETTLE_WINDOW_MS + 5_000)

    const redrive = await store.claimSlot(params())
    expect(redrive.kind).toBe("redrive")
    if (redrive.kind !== "redrive") throw new Error("unreachable")
    expect(redrive.leaseId).not.toBe(first.leaseId)
    expect(await countRows()).toBe(1)
  })

  it("frees a slot whose sponsor failed", async () => {
    const claimed = await store.claimSlot(params())
    if (claimed.kind !== "new") throw new Error("expected new")
    await store.releaseSlot({ ...params(), leaseId: claimed.leaseId })

    expect(await countRows()).toBe(0)
    expect((await store.claimSlot(params())).kind).toBe("new")
  })

  it("ignores a release from a superseded lease", async () => {
    const first = await store.claimSlot(params())
    if (first.kind !== "new") throw new Error("expected new")
    await backdate(params(), SETTLE_WINDOW_MS + 5_000)
    const redrive = await store.claimSlot(params())
    if (redrive.kind !== "redrive") throw new Error("expected redrive")

    // The original owner finally fails and tries to clean up — it no longer owns the slot.
    await store.releaseSlot({ ...params(), leaseId: first.leaseId })
    expect(await countRows()).toBe(1)

    await store.releaseSlot({ ...params(), leaseId: redrive.leaseId })
    expect(await countRows()).toBe(0)
  })

  it("never deletes a slot whose sponsor succeeded", async () => {
    const claimed = await store.claimSlot(params())
    if (claimed.kind !== "new") throw new Error("expected new")
    await store.markSponsored(params())

    await store.releaseSlot({ ...params(), leaseId: claimed.leaseId })
    expect(await countRows()).toBe(1)
  })

  it("counts a success that lands after the slot was released", async () => {
    const claimed = await store.claimSlot(params())
    if (claimed.kind !== "new") throw new Error("expected new")
    await store.releaseSlot({ ...params(), leaseId: claimed.leaseId })
    expect(await countRows()).toBe(0)

    await store.markSponsored(params())
    expect(await countRows()).toBe(1)
  })

  it("records one success no matter how often it is marked", async () => {
    await store.claimSlot(params())
    await store.markSponsored(params())
    await store.markSponsored(params())

    const r = await pool.query(`SELECT COUNT(*)::int AS n FROM sponsorship_quota`)
    expect((r.rows[0] as { n: number }).n).toBe(1)
    expect((await store.claimSlot(params())).kind).toBe("replay")
  })
})

describe("PgSponsorshipQuotaStore — concurrency", () => {
  it("never admits more than max when claims race", async () => {
    const results = await Promise.all([
      store.claimSlot(params({ nonce: 0n, max: 2 })),
      store.claimSlot(params({ nonce: 1n, max: 2 })),
      store.claimSlot(params({ nonce: 2n, max: 2 })),
      store.claimSlot(params({ nonce: 3n, max: 2 })),
    ])
    expect(results.filter((r) => r.kind === "new")).toHaveLength(2)
    expect(results.filter((r) => r.kind === "denied")).toHaveLength(2)
    expect(await countRows()).toBe(2)
  })

  it("holds the cap when a failing claim releases while a rival slot is admitted", async () => {
    // A takes the only slot; B is blocked off the same slot rather than racing it downstream.
    const a = await store.claimSlot(params({ account: ACCOUNT_A, max: 1 }))
    if (a.kind !== "new") throw new Error("expected new")
    expect((await store.claimSlot(params({ account: ACCOUNT_A, max: 1 }))).kind).toBe("inflight")

    // A fails and gives the slot back; C legitimately takes the now-free capacity.
    await store.releaseSlot({ ...params({ account: ACCOUNT_A }), leaseId: a.leaseId })
    const c = await store.claimSlot(params({ account: ACCOUNT_B, max: 1 }))
    expect(c.kind).toBe("new")

    // A's op was never sponsored, so nothing restores its slot and C keeps the cap.
    expect(await countRows()).toBe(1)
    expect((await store.claimSlot(params({ account: ACCOUNT_A, max: 1 }))).kind).toBe("denied")
  })
})
