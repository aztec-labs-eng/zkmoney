import { describe, expect, it } from "vitest"

import { GRANT_DEADLINE_MARGIN_SECONDS } from "../src/config.js"
import { GRANT_MIN_WINDOW_SECONDS, capGrantWindowSeconds } from "../src/services/paymaster/paymaster_service.js"

const NOW = 1_700_000_000

describe("capGrantWindowSeconds — per-op R6b", () => {
  it("grants the full window when the deadline is far away", () => {
    const deadline = BigInt(NOW + 21_600)
    expect(capGrantWindowSeconds(NOW, 14_400, deadline)).toBe(14_400)
  })

  it("caps the window so validUntil dies before deadline − margin", () => {
    const deadline = BigInt(NOW + 3_600)
    expect(capGrantWindowSeconds(NOW, 14_400, deadline)).toBe(3_600 - GRANT_DEADLINE_MARGIN_SECONDS)
  })

  it("refuses when the capped window would be uselessly short", () => {
    const deadline = BigInt(NOW + GRANT_DEADLINE_MARGIN_SECONDS + GRANT_MIN_WINDOW_SECONDS - 1)
    expect(capGrantWindowSeconds(NOW, 14_400, deadline)).toBeNull()
  })

  it("passes exactly at the minimum-window boundary", () => {
    const deadline = BigInt(NOW + GRANT_DEADLINE_MARGIN_SECONDS + GRANT_MIN_WINDOW_SECONDS)
    expect(capGrantWindowSeconds(NOW, 14_400, deadline)).toBe(GRANT_MIN_WINDOW_SECONDS)
  })

  it("update ops (no deadline) keep the configured window", () => {
    expect(capGrantWindowSeconds(NOW, 14_400, null)).toBe(14_400)
  })
})
