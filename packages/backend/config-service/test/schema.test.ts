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

function envelope(policyManifest: unknown): unknown {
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
      claimFpc: {
        address: L2("5"),
        classId: L2("6"),
        meta: { configHash: "0xc0ffee", policyManifest },
      },
    },
    vkeys: { zkJwtVkeyHash: L2("2") },
  }
}

const rail = (name: string) => ({
  name,
  gate: "nameClaim",
  policy: {
    root: L2("1"),
    entries: [{ kind: 4, target: L2("0"), selector: L2("0"), maxFee: "1" }],
  },
})

describe("deploy envelope: claimFpc rails", () => {
  it("accepts a rail set a client can resolve a declared name against", () => {
    const parsed = parseManifestEnvelope(
      envelope({
        version: 2,
        depth: 6,
        rails: [rail("registration-broadcast"), rail("registered")],
      }),
    )
    expect(
      (parsed.contracts.claimFpc.meta.policyManifest as { rails: { name: string }[] }).rails.map(
        (r) => r.name,
      ),
    ).toEqual(["registration-broadcast", "registered"])
  })

  it("holds the policy manifest to the wallet's reader rules", () => {
    const bySelf = { kind: 3, target: L2("1"), selector: L2("1"), maxFee: "1" }
    const policy = { root: L2("1"), entries: [bySelf] }
    expect(() =>
      parseManifestEnvelope(envelope({ version: 2, depth: 6, rails: [{ ...rail("x"), policy }] })),
    ).toThrow(/BY_SELF/)
  })

  it("refuses an envelope with no policy manifest at all", () => {
    expect(() => parseManifestEnvelope(envelope(undefined))).toThrow(/policyManifest/)
  })
})

describe("file layer", () => {
  it("filename must equal <profileId>.json", () => {
    const dir = writeProfilesDir([stagingDoc()], ["renamed.json"])
    expect(() => loadProfilesDir(dir)).toThrow(ProfileLoadError)
  })
})
