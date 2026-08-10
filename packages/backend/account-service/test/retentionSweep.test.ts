/**
 * Retention wiring: one sweep pass covers both x-session tables, the boot timer actually invokes
 * every sweep with one failure never starving the others, and FREEZE suppresses it.
 * Sweep deletion logic for claims/quota lives with their stores' own suites.
 */
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from "vitest"

import { createPool } from "../src/db/pool.js"
import { PgXSessionStore } from "../src/stores/PgXSessionStore.js"
import { PgClaimStore } from "../src/stores/PgClaimStore.js"
import { PgSponsorshipQuotaStore } from "../src/stores/PgSponsorshipQuotaStore.js"
import { createApp } from "../app.js"
import { domainOnlyConfig } from "./harness/config.js"

const pool = createPool()
const sessions = new PgXSessionStore(pool)

beforeEach(async () => {
  await pool.query("TRUNCATE x_sessions")
  await pool.query("TRUNCATE x_oauth_handshakes")
})

afterEach(() => {
  vi.useRealTimers()
  vi.restoreAllMocks()
})

afterAll(async () => {
  await pool.end()
})

describe("PgXSessionStore.cleanupExpired", () => {
  it("drops expired sessions AND handshakes in one pass, keeps live rows", async () => {
    const now = Math.floor(Date.now() / 1000)
    await sessions.createSession({
      sessionId: "dead",
      subject: "x_a",
      boundName: Buffer.alloc(32, 1),
      publicKey: {},
      expiresAtSeconds: now - 60,
    })
    await sessions.createSession({
      sessionId: "live",
      subject: "x_b",
      boundName: Buffer.alloc(32, 2),
      publicKey: {},
      expiresAtSeconds: now + 3600,
    })
    await sessions.putHandshake("dead-state", "v1", now - 60)
    await sessions.putHandshake("live-state", "v2", now + 3600)

    await sessions.cleanupExpired()

    const s = await pool.query("SELECT session_id FROM x_sessions")
    expect(s.rows.map((r) => r.session_id)).toEqual(["live"])
    const h = await pool.query("SELECT state FROM x_oauth_handshakes")
    expect(h.rows.map((r) => r.state)).toEqual(["live-state"])
  })
})

describe("createApp — retention timer", () => {
  /** Spies on every sweep the timer owns; it must reach all of them. */
  function spySweeps() {
    return {
      session: vi.spyOn(PgXSessionStore.prototype, "cleanupExpired").mockResolvedValue(undefined),
      claim: vi.spyOn(PgClaimStore.prototype, "cleanupExpired").mockResolvedValue(0),
      quota: vi.spyOn(PgSponsorshipQuotaStore.prototype, "cleanupExpired").mockResolvedValue(0),
      settle: vi.spyOn(PgSponsorshipQuotaStore.prototype, "settleAbandoned").mockResolvedValue(0),
    }
  }

  it("fires every sweep once the interval elapses", async () => {
    vi.useFakeTimers()
    const sweeps = spySweeps()
    const { shutdown } = await createApp(domainOnlyConfig())
    try {
      expect(sweeps.claim).not.toHaveBeenCalled()
      await vi.advanceTimersByTimeAsync(600_000)
      expect(sweeps.session).toHaveBeenCalledTimes(1)
      expect(sweeps.claim).toHaveBeenCalledTimes(1)
      expect(sweeps.quota).toHaveBeenCalledTimes(1)
      expect(sweeps.settle).toHaveBeenCalledTimes(1)
    } finally {
      await shutdown()
    }
  })

  it("one failing sweep never starves the other two", async () => {
    vi.useFakeTimers()
    const sweeps = spySweeps()
    sweeps.claim.mockRejectedValue(new Error("claims table on fire"))
    vi.spyOn(console, "error").mockImplementation(() => {})
    const { shutdown } = await createApp(domainOnlyConfig())
    try {
      await vi.advanceTimersByTimeAsync(600_000)
      expect(sweeps.session).toHaveBeenCalledTimes(1)
      expect(sweeps.quota).toHaveBeenCalledTimes(1)
      expect(console.error).toHaveBeenCalled()
    } finally {
      await shutdown()
    }
  })

  it("runs no sweep under FREEZE — the kill switch preserves evidence", async () => {
    vi.useFakeTimers()
    const sweeps = spySweeps()
    const { shutdown } = await createApp(domainOnlyConfig({ freeze: true }))
    try {
      await vi.advanceTimersByTimeAsync(600_000 * 3)
      expect(sweeps.session).not.toHaveBeenCalled()
      expect(sweeps.claim).not.toHaveBeenCalled()
      expect(sweeps.quota).not.toHaveBeenCalled()
      expect(sweeps.settle).not.toHaveBeenCalled()
    } finally {
      await shutdown()
    }
  })

  it("stops sweeping after shutdown", async () => {
    vi.useFakeTimers()
    const sweeps = spySweeps()
    const { shutdown } = await createApp(domainOnlyConfig())
    await vi.advanceTimersByTimeAsync(600_000)
    await shutdown()
    await vi.advanceTimersByTimeAsync(600_000 * 3)
    expect(sweeps.claim).toHaveBeenCalledTimes(1)
  })
})
