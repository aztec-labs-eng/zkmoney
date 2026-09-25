import { describe, expect, it } from "vitest"
import { exportErrorReport, type StoredErrorReport } from "../src/posthog/errorReportExport.js"

const report: StoredErrorReport = {
  posthog_uuid: "64d29034-0510-4e84-89bc-30dca6bd9339",
  created_at: new Date("2026-09-01T12:34:56.789Z"),
  report_environment: "staging",
  title: "Unexpected error",
  message: "Failed to fetch https://node.example/alice?token=secret",
  detail:
    "TypeError: Failed to fetch alice@private.example\n    at alice (https://wallet.example/src/DepositScreen.tsx:42:7)\n    at secret (/home/alice/private.ts:12:3)",
  context: "deposit:send",
  platform: "web",
  app_version: "1.2.3",
}

describe("error report export", () => {
  it.each([
    ["campaign:reserve", "Reserve failed"],
    ["campaign:reserve", "Sign in failed"],
    ["campaign:eligibility", "Eligibility claim failed"],
    ["campaign:queue", "Saving contact email failed"],
    ["campaign:queue", "Turning on reminder emails failed"],
    ["campaign:push", "Push subscription failed"],
  ])("preserves campaign metadata for %s without free text", (context, title) => {
    const event = exportErrorReport({
      ...report,
      platform: "campaign-web",
      app_version: "1",
      context,
      title,
    })
    expect(event.properties).toMatchObject({
      platform: "campaign-web",
      app_version: "1",
      context,
      title,
      error_category: "network",
    })
    expect(JSON.stringify(event)).not.toContain("alice")
    expect(JSON.stringify(event)).not.toContain("secret")
  })
  it("omits interpolated campaign error titles while preserving the report context", () => {
    const event = exportErrorReport({
      ...report,
      platform: "campaign-web",
      app_version: "1",
      context: "campaign:reserve",
      title: "Passkey refused: alice@example.com",
    })
    expect(event.properties).toMatchObject({
      platform: "campaign-web",
      context: "campaign:reserve",
      title: "Reported error",
    })
    expect(JSON.stringify(event)).not.toContain("alice")
  })
  it("keeps categories and reviewed stack locations without free text or identity", () => {
    const event = exportErrorReport({
      ...report,
      session_id: "analytics-id",
      user_agent: "private",
    } as StoredErrorReport)
    expect(event).toMatchObject({
      uuid: report.posthog_uuid,
      distinct_id: `error-report:${report.posthog_uuid}`,
      timestamp: report.created_at.toISOString(),
      properties: {
        title: "Unexpected error",
        error_category: "network",
        error_type: "TypeError",
        context: "deposit:send",
        platform: "web",
        app_version: "1.2.3",
        $process_person_profile: false,
        $process_person_profiles: false,
        $geoip_disable: true,
      },
    })
    expect(event.properties.diagnostic_detail).toContain("DepositScreen.tsx:42:7")
    for (const secret of [
      "alice",
      "private",
      "https:",
      "analytics-id",
      "user_agent",
      "session_id",
      "secret",
    ]) {
      expect(JSON.stringify(event)).not.toContain(secret)
    }
  })
  it.each([
    "alice",
    "alice@example.com",
    "@alice",
    `0x${"a".repeat(40)}`,
    "<script>alert(1)</script>",
    '{"token":"secret"}',
  ])("omits unsupported content: %s", (secret) => {
    const event = exportErrorReport({
      ...report,
      title: secret,
      message: secret,
      detail: secret,
      platform: secret,
      context: secret,
      app_version: secret,
    })
    expect(JSON.stringify(event)).not.toContain(secret)
    expect(event.properties).toMatchObject({
      title: "Reported error",
      platform: "unknown",
      context: "unknown",
      app_version: "unknown",
      error_category: "unknown",
    })
  })
  it("has stable identity and timestamp; separate reports never share identity", () => {
    expect(exportErrorReport(report)).toEqual(exportErrorReport(report))
    expect(
      exportErrorReport({ ...report, posthog_uuid: "96285fce-6aba-48f9-808f-89e986743994" })
        .distinct_id,
    ).not.toBe(exportErrorReport(report).distinct_id)
  })
  it("validates persisted routing and report identity", () => {
    expect(() => exportErrorReport({ ...report, posthog_uuid: "bad" })).toThrow()
    expect(() =>
      exportErrorReport({ ...report, report_environment: null } as unknown as StoredErrorReport),
    ).toThrow()
  })
  it.each(["dev", "a".repeat(40), "1.2.3-rc.2"])(
    "accepts a supported build identity: %s",
    (version) => {
      expect(exportErrorReport({ ...report, app_version: version }).properties.app_version).toBe(
        version,
      )
    },
  )
})

describe("error report env export", () => {
  const V1_KEYS = [
    "report_id",
    "reported_at",
    "metrics_environment",
    "export_version",
    "platform",
    "app_version",
    "context",
    "title",
    "message",
    "error_category",
    "error_type",
    "diagnostic_detail",
    "diagnostic_policy",
    "$process_person_profile",
    "$process_person_profiles",
    "$geoip_disable",
  ]
  const env = {
    device_class: "phone",
    os: "ios",
    os_major: 18,
    browser: "safari",
    browser_major: 26,
    provider: "icloud_keychain",
  }

  it("exports the device families under version 2 and never the majors", () => {
    const { device_class, os, browser, provider, ...rest } = exportErrorReport({
      ...report,
      env,
    }).properties
    expect({ device_class, os, browser, provider }).toEqual({
      device_class: "phone",
      os: "ios",
      browser: "safari",
      provider: "icloud_keychain",
    })
    expect(rest).toEqual({ ...exportErrorReport(report).properties, export_version: 2 })
  })

  it("exports today's version 1 shape without an env", () => {
    const event = exportErrorReport(report)
    expect(Object.keys(event.properties).sort()).toEqual([...V1_KEYS].sort())
    expect(event.properties.export_version).toBe(1)
    expect(exportErrorReport({ ...report, env: null })).toEqual(event)
  })

  it.each([
    ["an unlisted provider", { ...env, provider: "lastpass" }],
    ["a negative major", { ...env, os_major: -1 }],
    ["a fractional major", { ...env, os_major: 15.5 }],
    ["an extra key", { ...env, user_agent: "Mozilla/5.0" }],
    ["a missing family", { device_class: "phone", os: "ios", browser: "safari" }],
    ["a non-object", "phone"],
  ])("exports the version 1 shape for an env with %s", (_case, invalid) => {
    expect(exportErrorReport({ ...report, env: invalid })).toEqual(exportErrorReport(report))
  })
})

it("retains minified build locations without exporting bundle names or URLs", () => {
  const event = exportErrorReport({
    ...report,
    detail:
      "TypeError: secret\n    at secret (https://private.example/assets/index-private.js:25:9876)",
  })
  expect(event.properties.diagnostic_detail).toContain("JavaScript:25:9876")
  expect(event.properties.diagnostic_detail).not.toContain("private")
})

it.each([
  "load@https://private.example/index-secret.js:11:22\nnext@https://private.example/index-secret.js:33:44",
  "load@https://private.example/index-secret.js:11:22\n@https://private.example/index-secret.js:33:44",
])("keeps the first Firefox/Safari frame without a Chromium header", (detail) => {
  const event = exportErrorReport({ ...report, detail })
  expect(event.properties.diagnostic_detail).toContain("JavaScript:11:22")
  expect(event.properties.diagnostic_detail).toContain("JavaScript:33:44")
  expect(event.properties.error_type).toBe("Unknown")
  expect(JSON.stringify(event)).not.toContain("private")
  expect(JSON.stringify(event)).not.toContain("secret")
})
