import { describe, expect, it } from "vitest"

import { exportErrorReport } from "../src/posthog/errorReportExport.js"
import { projectPasskeyCeremony } from "../src/routes/events.js"

const sha = "0123456789abcdef0123456789abcdef01234567"
const valid = ["dev", sha, "0.0.1", "1.2.3", "1234.5678.9012", "1.4.0-alpha.1", "1.4.0-rc.2"]
const invalid = [
  "",
  "DEV",
  " dev",
  "dev\n",
  sha.toUpperCase(),
  sha.slice(1),
  `${sha}0`,
  "x".repeat(64),
  "1.2",
  "v1.2.3",
  "12345.1.1",
  "1.2.3-beta",
  "1.2.3-preview.1",
  "1.2.3-rc.12345",
  "smuggle@1.2.3",
  "fbfc3007-154e-4ecc-8c0b-6e020557d7bd",
]

const walletVersion = (version: string) =>
  projectPasskeyCeremony({ event: "passkey_ceremony", platform: "web", app_version: version })
    .app_version
const exportedVersion = (version: string) =>
  exportErrorReport({
    posthog_uuid: "64d29034-0510-4e84-89bc-30dca6bd9339",
    created_at: new Date("2026-09-01T12:34:56.789Z"),
    report_environment: "staging",
    title: "Unexpected error",
    message: "m",
    detail: null,
    context: null,
    platform: "web",
    app_version: version,
  }).properties.app_version

describe("app version grammar", () => {
  it("accepts the same versions for wallet passkey rows and error-report exports", () => {
    for (const version of valid) {
      expect(walletVersion(version)).toBe(version)
      expect(exportedVersion(version)).toBe(version)
    }
  })

  it("rejects the same versions in both", () => {
    for (const version of invalid) {
      expect(walletVersion(version)).toBeNull()
      expect(exportedVersion(version)).toBe("unknown")
    }
  })

  it("accepts the campaign's 1 only in the export", () => {
    expect(walletVersion("1")).toBeNull()
    expect(exportedVersion("1")).toBe("1")
  })
})
