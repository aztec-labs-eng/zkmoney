import { describe, expect, it } from "vitest"
import { DEFAULT_PROFILES_DIR, loadProfilesDir, ProfileLoadError } from "../src/profiles.ts"
import { parseManifestEnvelope } from "../src/manifestSliceSchema.ts"
import { STAGING_PROFILE_ID, stagingDoc, writeProfilesDir } from "./helpers.ts"

/**
 * The documents this package ships, the file layer that loads them, and the deploy envelope this
 * host accepts. Profile-schema *rules* are the contract's own concern and are tested in
 * @obsidion/config-client.
 */

describe("shipped profiles", () => {
  it("every committed profile document validates strictly", () => {
    const profiles = loadProfilesDir(DEFAULT_PROFILES_DIR)
    expect(profiles.size).toBeGreaterThan(0)
    expect([...profiles.keys()]).toContain(STAGING_PROFILE_ID)
  })
})

const L2 = (tag: string) => `0x${tag.repeat(64).slice(0, 64)}`

function envelope(meta: unknown): unknown {
  return {
    network: "testnet",
    slot: "v5",
    gitSha: "a".repeat(40),
    oxide: {
      manifestUrl: "https://example.invalid/manifest.json",
      portal: `0x${"a".repeat(40)}`,
      timestamp: "2026-09-02T00:00:00.000Z",
    },
    contracts: {
      claimFpc: { address: L2("5"), classId: L2("6"), meta },
    },
  }
}

/** The meta of a ClaimFPC with these rails; `config` overrides what its config holds. */
const railMeta = (names: string[], config: Record<string, unknown> = {}) => ({
  config: {
    namePortalRecipient: L2("8"),
    rails: names.map((name) => ({ name, gate: "nameClaim" })),
    ...config,
  },
})

describe("deploy envelope: claimFpc config", () => {
  it("accepts a rail set a client can resolve a declared name against", () => {
    const parsed = parseManifestEnvelope(envelope(railMeta(["registration", "registered"])))
    expect(parsed.contracts.claimFpc.meta.config.rails.map((r) => r.name)).toEqual([
      "registration",
      "registered",
    ])
  })

  it("refuses the record of a ClaimFPC that keeps its config on chain", () => {
    const { config } = railMeta(["registered"])
    expect(() =>
      parseManifestEnvelope(envelope({ configHash: L2("7"), policyManifest: config })),
    ).toThrow(/claimFpc\.meta\.config/)
  })

  it("refuses a config that names no recipient of the NamePortal's messages", () => {
    expect(() =>
      parseManifestEnvelope(envelope(railMeta(["registered"], { namePortalRecipient: undefined }))),
    ).toThrow(/namePortalRecipient/)
  })

  it("refuses two rails answering to the same declared name", () => {
    expect(() => parseManifestEnvelope(envelope(railMeta(["x", "x"])))).toThrow(/unique/)
  })

  it("refuses more rails than the contract has slots for, and none at all", () => {
    expect(() => parseManifestEnvelope(envelope(railMeta([])))).toThrow(/config\.rails/)
    expect(() => parseManifestEnvelope(envelope(railMeta(["a", "b", "c", "d", "e", "f"])))).toThrow(
      /config\.rails/,
    )
  })

  it("accepts an older deployer's envelope that still carries the retired vkey hash", () => {
    const old = {
      ...(envelope(railMeta(["x"])) as object),
      vkeys: { zkJwtVkeyHash: L2("2") },
    }
    expect(parseManifestEnvelope(old).contracts.claimFpc.address).toBe(L2("5"))
  })

  it("refuses an envelope with no config at all", () => {
    expect(() => parseManifestEnvelope(envelope(undefined))).toThrow(/claimFpc\.meta/)
  })
})

describe("file layer", () => {
  it("filename must equal <profileId>.json", () => {
    const dir = writeProfilesDir([stagingDoc()], ["renamed.json"])
    expect(() => loadProfilesDir(dir)).toThrow(ProfileLoadError)
  })
})
