import { describe, expect, it } from "vitest"

import {
  PASSKEY_BROWSER_FAMILIES,
  PASSKEY_DEVICE_CLASSES,
  PASSKEY_MAJOR_MAX,
  PASSKEY_MAJOR_MIN,
  PASSKEY_OS_FAMILIES,
  PASSKEY_PROVIDERS,
  PASSKEY_REPORT_ENV_KEYS,
  PASSKEY_REPORT_EXPORT_KEYS,
} from "../../../passkey-web/src/policy/passkeyTelemetryVocabulary.ts"
import {
  ReportEnvSchema,
  exportErrorReport,
  type StoredErrorReport,
} from "../src/posthog/errorReportExport.js"

const FAMILIES = {
  device_class: PASSKEY_DEVICE_CLASSES,
  os: PASSKEY_OS_FAMILIES,
  browser: PASSKEY_BROWSER_FAMILIES,
  provider: PASSKEY_PROVIDERS,
}
const MAJORS = ["os_major", "browser_major"] as const

const env = {
  device_class: "laptop",
  os: "windows",
  os_major: 11,
  browser: "edge",
  browser_major: 140,
  provider: "windows_hello",
}
const report: StoredErrorReport = {
  posthog_uuid: "64d29034-0510-4e84-89bc-30dca6bd9339",
  created_at: new Date("2026-09-01T12:00:00.000Z"),
  report_environment: "staging",
  title: "Unexpected error",
  message: "unknown",
  detail: null,
  context: null,
  platform: "web",
  app_version: "dev",
}

describe("error report env against the passkey-web vocabulary", () => {
  it("lists exactly the vocabulary's env keys and family values", () => {
    const shape = ReportEnvSchema.shape
    expect(Object.keys(shape).sort()).toEqual([...PASSKEY_REPORT_ENV_KEYS].sort())
    expect([...Object.keys(FAMILIES), ...MAJORS].sort()).toEqual(
      [...PASSKEY_REPORT_ENV_KEYS].sort(),
    )
    for (const [key, values] of Object.entries(FAMILIES)) {
      expect([...shape[key as keyof typeof FAMILIES].options].sort()).toEqual([...values].sort())
    }
  })

  it("accepts every family value and both major bounds", () => {
    for (const [key, values] of Object.entries(FAMILIES)) {
      for (const value of values) {
        expect(ReportEnvSchema.safeParse({ ...env, [key]: value }).success).toBe(true)
      }
    }
    for (const key of MAJORS) {
      for (const value of [PASSKEY_MAJOR_MIN, PASSKEY_MAJOR_MAX]) {
        expect(ReportEnvSchema.safeParse({ ...env, [key]: value }).success).toBe(true)
      }
      for (const value of [PASSKEY_MAJOR_MIN - 1, PASSKEY_MAJOR_MAX + 1]) {
        expect(ReportEnvSchema.safeParse({ ...env, [key]: value }).success).toBe(false)
      }
    }
  })

  it("exports exactly the vocabulary's export keys beside the report fields", () => {
    const withEnv = Object.keys(exportErrorReport({ ...report, env }).properties)
    const without = new Set(Object.keys(exportErrorReport(report).properties))
    expect(withEnv.filter((key) => !without.has(key)).sort()).toEqual(
      [...PASSKEY_REPORT_EXPORT_KEYS].sort(),
    )
  })
})
