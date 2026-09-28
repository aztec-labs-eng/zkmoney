import { describe, expect, it } from "vitest"

import {
  PASSKEY_BROWSER_FAMILIES,
  PASSKEY_DEVICE_CLASSES,
  PASSKEY_MAJOR_MAX,
  PASSKEY_MAJOR_MIN,
  PASSKEY_OS_FAMILIES,
  PASSKEY_PROVIDERS,
  PASSKEY_REPORT_ENV_KEYS,
} from "../../../passkey-web/src/policy/passkeyTelemetryVocabulary.ts"
import { ReportEnvSchema } from "../src/routes/errorReports.js"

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
})
