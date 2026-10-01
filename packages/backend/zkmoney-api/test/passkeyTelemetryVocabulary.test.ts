import { describe, expect, it } from "vitest"

import {
  PASSKEY_CAMPAIGN_APP_VERSION,
  PASSKEY_CEREMONY_ENUM_PROPS as VOCABULARY_ENUM_PROPS,
  PASSKEY_CEREMONY_EVENT,
  PASSKEY_CEREMONY_INTEGER_PROPS as VOCABULARY_INTEGER_PROPS,
  PASSKEY_CEREMONY_VERSION_PROPS as VOCABULARY_VERSION_PROPS,
  PASSKEY_MAJOR_MAX,
  PASSKEY_MAJOR_MIN,
  PASSKEY_TELEMETRY_PLATFORMS,
  PASSKEY_VERSION_PATTERN as VOCABULARY_VERSION_PATTERN,
} from "../../../passkey-web/src/policy/passkeyTelemetryVocabulary.ts"
import {
  FORWARDED_EVENTS,
  PASSKEY_CEREMONY_ENUM_PROPS,
  PASSKEY_CEREMONY_MAJOR_PROPS,
  PASSKEY_CEREMONY_VERSION_PROPS,
  PASSKEY_VERSION_PATTERN,
  forwardedEnvelope,
  projectPasskeyCeremony,
} from "../src/routes/events.js"

const VERSIONS_KEPT = ["26.2", "14.0", "1.0", "999.999", "15.10"]
const VERSIONS_DROPPED = [
  "26.2.1",
  "26",
  "026.2",
  "26.02",
  "26.2 ",
  " 26.2",
  "26.2\n",
  "26.2\n1",
  "0.1",
  "1000.0",
  "26.1000",
  "26.",
  ".2",
  "",
  26.2,
  null,
]

// Wallet rows: the only platform that keeps every prop, flow included.
const payloadOf = (props: Record<string, unknown>) =>
  projectPasskeyCeremony({ event: PASSKEY_CEREMONY_EVENT, platform: "web", props }).payload

describe("passkey_ceremony projection against the passkey-web vocabulary", () => {
  it("lists exactly the vocabulary's props and values", () => {
    const sorted = (entries: Iterable<[string, Iterable<string>]>) =>
      Object.fromEntries([...entries].map(([key, values]) => [key, [...values].sort()]))
    expect(sorted(PASSKEY_CEREMONY_ENUM_PROPS)).toEqual(
      sorted(Object.entries(VOCABULARY_ENUM_PROPS)),
    )
    expect([...PASSKEY_CEREMONY_MAJOR_PROPS].sort()).toEqual([...VOCABULARY_INTEGER_PROPS].sort())
    expect([...PASSKEY_CEREMONY_VERSION_PROPS].sort()).toEqual([...VOCABULARY_VERSION_PROPS].sort())
    expect(PASSKEY_VERSION_PATTERN.source).toBe(VOCABULARY_VERSION_PATTERN.source)
    expect(PASSKEY_VERSION_PATTERN.flags).toBe(VOCABULARY_VERSION_PATTERN.flags)
    expect(FORWARDED_EVENTS.has(PASSKEY_CEREMONY_EVENT)).toBe(true)
  })

  it("keeps a major.minor version and drops a patch or anything malformed", () => {
    for (const key of VOCABULARY_VERSION_PROPS) {
      for (const value of VERSIONS_KEPT) {
        expect(VOCABULARY_VERSION_PATTERN.test(value), value).toBe(true)
        expect(payloadOf({ [key]: value })).toEqual({ [key]: value })
      }
      for (const value of VERSIONS_DROPPED) {
        if (typeof value === "string") {
          expect(VOCABULARY_VERSION_PATTERN.test(value), JSON.stringify(value)).toBe(false)
        }
        // The rest of the row is kept.
        expect(payloadOf({ [key]: value, outcome: "refused" })).toEqual({ outcome: "refused" })
      }
    }
  })

  it("keeps every vocabulary value and both major bounds", () => {
    for (const [key, values] of Object.entries(VOCABULARY_ENUM_PROPS)) {
      for (const value of values) expect(payloadOf({ [key]: value })).toEqual({ [key]: value })
    }
    for (const key of VOCABULARY_INTEGER_PROPS) {
      for (const value of [PASSKEY_MAJOR_MIN, PASSKEY_MAJOR_MAX]) {
        expect(payloadOf({ [key]: value })).toEqual({ [key]: value })
      }
    }
  })

  it("drops keys, values and majors outside the vocabulary", () => {
    expect(payloadOf({ aaguid: "unknown", duration_ms: 10, constructor: "create" })).toEqual({})
    for (const key of Object.keys(VOCABULARY_ENUM_PROPS)) {
      for (const value of ["not_a_value", "", 1, true, null, {}, ["unknown"]]) {
        expect(payloadOf({ [key]: value })).toEqual({})
      }
    }
    for (const key of VOCABULARY_INTEGER_PROPS) {
      for (const value of [
        PASSKEY_MAJOR_MIN - 1,
        PASSKEY_MAJOR_MAX + 1,
        15.5,
        "15",
        Number.POSITIVE_INFINITY,
        Number.NaN,
        null,
      ]) {
        expect(payloadOf({ [key]: value })).toEqual({})
      }
    }
  })

  it("stores and exports every vocabulary platform and the campaign version", () => {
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
