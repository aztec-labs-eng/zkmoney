/**
 * Retention wiring: the boot timer invokes every sweep, one failure never starves the other, and
 * FREEZE suppresses it. Sweep deletion logic for domain claims / name reservations lives with
 * their own stores' suites.
 */
import { afterEach, describe, expect, it, vi } from "vitest"

import { PgClaimStore } from "../../src/stores/PgClaimStore.js"
import { PgNamePolicyStore } from "../../src/stores/PgNamePolicyStore.js"
import { PgDepositReceiptStore } from "../../src/depositReceipts/PgDepositReceiptStore.js"
import { createApp } from "../../app.js"
import { domainOnlyConfig } from "../harness/config.js"

afterEach(() => {
  vi.useRealTimers()
  vi.restoreAllMocks()
})

describe("createApp — retention timer", () => {
  /** Spies on every sweep the timer owns; it must reach all of them. */
  function spySweeps() {
    return {
      claim: vi.spyOn(PgClaimStore.prototype, "cleanupExpired").mockResolvedValue(0),
      reservation: vi
        .spyOn(PgNamePolicyStore.prototype, "cleanupExpiredReservations")
        .mockResolvedValue(0),
      drawn: vi.spyOn(PgNamePolicyStore.prototype, "deleteExpiredDrawnGrants").mockResolvedValue(0),
      receipts: vi.spyOn(PgDepositReceiptStore.prototype, "cleanupExpired").mockResolvedValue(0),
    }
  }

  it("fires every sweep once the interval elapses", async () => {
    vi.useFakeTimers()
    const sweeps = spySweeps()
    const { shutdown } = await createApp(domainOnlyConfig())
    try {
      expect(sweeps.claim).not.toHaveBeenCalled()
      await vi.advanceTimersByTimeAsync(600_000)
      expect(sweeps.claim).toHaveBeenCalledTimes(1)
      expect(sweeps.reservation).toHaveBeenCalledTimes(1)
      expect(sweeps.drawn).toHaveBeenCalledTimes(1)
      expect(sweeps.receipts).toHaveBeenCalledTimes(1)
    } finally {
      await shutdown()
    }
  })

  it("one failing sweep never starves the other", async () => {
    vi.useFakeTimers()
    const sweeps = spySweeps()
    sweeps.claim.mockRejectedValue(new Error("claims table on fire"))
    vi.spyOn(console, "error").mockImplementation(() => {})
    const { shutdown } = await createApp(domainOnlyConfig())
    try {
      await vi.advanceTimersByTimeAsync(600_000)
      expect(sweeps.reservation).toHaveBeenCalledTimes(1)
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
      expect(sweeps.claim).not.toHaveBeenCalled()
      expect(sweeps.reservation).not.toHaveBeenCalled()
      expect(sweeps.drawn).not.toHaveBeenCalled()
      expect(sweeps.receipts).not.toHaveBeenCalled()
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
