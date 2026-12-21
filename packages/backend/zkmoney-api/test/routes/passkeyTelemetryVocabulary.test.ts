import { describe, expect, it } from "vitest"

import {
  PASSKEY_CAMPAIGN_APP_VERSION,
  PASSKEY_CEREMONY_ENUM_PROPS,
  PASSKEY_CEREMONY_EVENT,
  PASSKEY_CEREMONY_INTEGER_PROPS,
  PASSKEY_TELEMETRY_PLATFORMS,
} from "@obsidion/core/passkeyTelemetry"
import {
  FORWARDED_EVENTS,
  forwardedEnvelope,
  projectPasskeyCeremony,
} from "../../src/routes/events.js"

// Wallet rows: the only platform that keeps every prop, flow included.
const payloadOf = (props: Record<string, unknown>) =>
  projectPasskeyCeremony({ event: PASSKEY_CEREMONY_EVENT, platform: "web", props }).payload

describe("passkey_ceremony projection against the passkey vocabulary", () => {
  it("keeps every vocabulary value and both bounds of each whole number, and nothing past them", () => {
    for (const [key, values] of Object.entries(PASSKEY_CEREMONY_ENUM_PROPS)) {
      for (const value of values) expect(payloadOf({ [key]: value })).toEqual({ [key]: value })
    }
    for (const [key, [min, max]] of Object.entries(PASSKEY_CEREMONY_INTEGER_PROPS)) {
      for (const value of [min, max]) expect(payloadOf({ [key]: value })).toEqual({ [key]: value })
      for (const value of [min - 1, max + 1, min + 0.5])
        expect(payloadOf({ [key]: value })).toEqual({})
    }
  })

  it("stores and exports every vocabulary platform and the campaign version", () => {
    expect(FORWARDED_EVENTS.has(PASSKEY_CEREMONY_EVENT)).toBe(true)
    for (const platform of PASSKEY_TELEMETRY_PLATFORMS) {
      const row = projectPasskeyCeremony({ event: PASSKEY_CEREMONY_EVENT, platform })
      expect(row.platform).toBe(platform)
      expect(forwardedEnvelope(platform, undefined)).toEqual({ platform })
    }
    const campaign = projectPasskeyCeremony({
      event: PASSKEY_CEREMONY_EVENT,
      platform: "campaign-web",
      app_version: PASSKEY_CAMPAIGN_APP_VERSION,
    })
    expect(campaign.app_version).toBe(PASSKEY_CAMPAIGN_APP_VERSION)
    expect(forwardedEnvelope("campaign-web", PASSKEY_CAMPAIGN_APP_VERSION)).toEqual({
      platform: "campaign-web",
      app_version: PASSKEY_CAMPAIGN_APP_VERSION,
    })
  })
})
