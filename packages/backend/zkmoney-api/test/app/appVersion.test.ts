import { describe, expect, it } from "vitest"

import { projectPasskeyCeremony } from "../../src/routes/events.js"

const sha = "0123456789abcdef0123456789abcdef01234567"
const valid = [
  "dev",
  sha,
  "0.0.1",
  "1.2.3",
  "1234.5678.9012",
  "1.4.0-alpha.1",
  "1.4.0-rc.2",
  // The mobile app's build number: the UTC minute on iOS, minutes since 1970 on Android.
  "0.0.1+202611271002",
  "0.0.1+29409840",
  "1.4.0-rc.2+7",
  `0.0.1+${"9".repeat(16)}`,
]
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
  "0.0.1+",
  "0.0.1+abc",
  "0.0.1+12ab",
  "0.0.1+1.2",
  "0.0.1+-1",
  "0.0.1++1",
  `0.0.1+${"9".repeat(17)}`,
  "dev+1",
  `${sha}+1`,
  "fbfc3007-154e-4ecc-8c0b-6e020557d7bd",
]

const walletVersion = (version: string) =>
  projectPasskeyCeremony({ event: "passkey_ceremony", platform: "web", app_version: version })
    .app_version

describe("app version grammar", () => {
  it("accepts wallet build versions on passkey rows", () => {
    for (const version of valid) expect(walletVersion(version)).toBe(version)
  })

  it("rejects other versions, including the campaign's 1", () => {
    for (const version of [...invalid, "1"]) expect(walletVersion(version)).toBeNull()
  })
})
