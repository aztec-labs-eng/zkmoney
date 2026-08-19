import { describe, expect, it } from "vitest"
import { DEFAULT_PROFILES_DIR, loadProfilesDir, ProfileLoadError } from "../src/profiles.ts"
import { STAGING_PROFILE_ID, stagingDoc, writeProfilesDir } from "./helpers.ts"

/**
 * The documents this package ships and the file layer that loads them. Schema *rules* are the
 * contract's own concern and are tested in @obsidion/config-service.
 */

describe("shipped profiles", () => {
  it("every committed profile document validates strictly", () => {
    const profiles = loadProfilesDir(DEFAULT_PROFILES_DIR)
    expect(profiles.size).toBeGreaterThan(0)
    expect([...profiles.keys()]).toContain(STAGING_PROFILE_ID)
  })

  it("prod-v5.json is the locked placeholder — real where known, sentinels elsewhere", () => {
    // The schema accepts any valid https URL or 40-hex sha, so a mistakenly-usable prod document
    // would pass strict validation. This pins the complete intended document instead: a producer
    // replacing sentinels edits this expectation deliberately, in the same change.
    const prod = loadProfilesDir(DEFAULT_PROFILES_DIR).get("prod-v5")?.profile
    expect(prod).toEqual({
      profileId: "prod-v5",
      network: "mainnet",
      publishedAt: "2026-08-18T00:00:00Z",
      shared: {
        l1ChainId: 1,
        xmtpEnv: "production",
        rollupVersion: "0",
      },
      current: "0.0.1",
      versions: {
        "0.0.1": {
          schemaVersion: "1",
          deployedAt: "1970-01-01T00:00:00Z",
          nodeUrl: "https://node.mainnet.invalid",
          l1RpcUrl: "https://ethereum-rpc.publicnode.com",
          accountServiceUrl: "https://account.mainnet.invalid",
          zkmoneyApiUrl: "https://api.mainnet.invalid",
          paylinkDomain: "https://paylink.zk.money",
          oxide: {
            manifestUrl: "https://d9eqr2iob6msp.cloudfront.net/prod.json",
            stack: "v5",
            expectedGitSha: "0".repeat(40),
            expectedEntryTimestamp: "1970-01-01T00:00:00Z",
          },
          contracts: {
            accountFactory: { address: "0x4cdcb56943088919e881f8d00a6db9083ef3b788" },
          },
        },
      },
    })
  })
})

describe("file layer", () => {
  it("filename must equal <profileId>.json", () => {
    const dir = writeProfilesDir([stagingDoc()], ["renamed.json"])
    expect(() => loadProfilesDir(dir)).toThrow(ProfileLoadError)
  })
})
