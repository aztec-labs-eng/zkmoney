import { readFileSync } from "node:fs"
import { describe, expect, it } from "vitest"

import { FORWARDED_EVENTS, sanitizeForwardedProps } from "../src/routes/events.js"

describe("wallet analytics forwarding contract", () => {
  it("forwards every event in the wallet producer vocabulary", () => {
    const source = readFileSync(
      new URL("../../../web-wallet/src/lib/analytics.ts", import.meta.url),
      "utf8",
    )
    const start = source.indexOf("export type AnalyticsEvent")
    const end = source.indexOf("export type AnalyticsProps")
    // Without this the check fails open: renaming or moving either type leaves an empty slice, no
    // parsed events, and a vacuous pass at exactly the moment drift is most likely.
    expect(start).toBeGreaterThan(-1)
    expect(end).toBeGreaterThan(start)

    const producerEvents = [...source.slice(start, end).matchAll(/\| "([^"]+)"/g)].map(
      (match) => match[1],
    )
    expect(producerEvents.length).toBeGreaterThan(40)
    expect(producerEvents.filter((event) => !FORWARDED_EVENTS.has(event))).toEqual([])
  })

  it.each([
    "paylink_visitor_chose",
    "withdrawal_swap_executed",
    "withdrawal_swap_recovered",
  ])("forwards the wallet event %s", (event) => {
    expect(FORWARDED_EVENTS.has(event)).toBe(true)
  })

  it("forwards only the closed paylink choice vocabulary", () => {
    expect(sanitizeForwardedProps({ choice: "account" })).toEqual({ choice: "account" })
    expect(sanitizeForwardedProps({ choice: "ethereum" })).toEqual({ choice: "ethereum" })
    expect(sanitizeForwardedProps({ choice: "0xuser-address" })).toEqual({})
  })

  it.each([
    "passkey_wrong_device",
    "passkey_device_bound",
    "passkey_no_wallet",
    "passkey_unsupported_provider",
    "passkey_phone_unreachable",
  ])("forwards the wallet failure code %s", (code) => {
    expect(sanitizeForwardedProps({ code })).toEqual({ code })
  })

  it.each(["withdrawal:swap-execute", "withdrawal:swap-recover"])(
    "forwards the wallet action %s",
    (action) => {
      expect(sanitizeForwardedProps({ action })).toEqual({ action })
    },
  )

  it("forwards swap reasons without opening a free-text channel", () => {
    expect(sanitizeForwardedProps({ reason: "stuck" })).toEqual({ reason: "stuck" })
    expect(sanitizeForwardedProps({ reason: "unswappable" })).toEqual({ reason: "unswappable" })
    expect(sanitizeForwardedProps({ reason: "wallet 0x123" })).toEqual({})
  })
})
