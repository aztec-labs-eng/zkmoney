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
        meta: { configHash: "0xc0ffee", policyManifest, namePortalRecipient: L2("8") },
      },
    },
  }
}

const rail = (name: string) => ({
  name,
  gate: "nameClaim",
  policy: { root: L2("7"), entries: [] },
})

describe("deploy envelope: claimFpc rails", () => {
  it("accepts a rail set a client can resolve a declared name against", () => {
    const parsed = parseManifestEnvelope(
      envelope({
        version: 3,
        depth: 6,
        rails: [rail("registration"), rail("registered")],
      }),
    )
    expect(
      (parsed.contracts.claimFpc.meta.policyManifest as { rails: { name: string }[] }).rails.map(
        (r) => r.name,
      ),
    ).toEqual(["registration", "registered"])
  })

  it("refuses a single-policy manifest that names no rails", () => {
    // The version-1 shape: one root for the whole FPC, so nothing can declare a rail.
    expect(() =>
      parseManifestEnvelope(envelope({ version: 1, depth: 6, root: L2("7"), entries: [] })),
    ).toThrow(/policyManifest/)
  })

  it("refuses the rails of a ClaimFPC that counts txs", () => {
    expect(() =>
      parseManifestEnvelope(envelope({ version: 2, depth: 6, rails: [rail("registered")] })),
    ).toThrow(/policyManifest/)
  })

  it("refuses an envelope that names no recipient of the NamePortal's messages", () => {
    const unnamed = envelope({ version: 3, depth: 6, rails: [rail("registered")] }) as {
      contracts: { claimFpc: { meta: { namePortalRecipient?: string } } }
    }
    delete unnamed.contracts.claimFpc.meta.namePortalRecipient
    expect(() => parseManifestEnvelope(unnamed)).toThrow(/namePortalRecipient/)
  })

  it("refuses two rails answering to the same declared name", () => {
    expect(() =>
      parseManifestEnvelope(envelope({ version: 3, depth: 6, rails: [rail("x"), rail("x")] })),
    ).toThrow(/unique/)
  })

  it("refuses more rails than the contract has slots for, and none at all", () => {
    expect(() => parseManifestEnvelope(envelope({ version: 3, depth: 6, rails: [] }))).toThrow(
      /policyManifest/,
    )
    expect(() =>
      parseManifestEnvelope(
        envelope({
          version: 3,
          depth: 6,
          rails: ["a", "b", "c", "d", "e"].map(rail),
        }),
      ),
    ).toThrow(/policyManifest/)
  })

  it("accepts an older deployer's envelope that still carries the retired vkey hash", () => {
    const old = {
      ...(envelope({ version: 3, depth: 6, rails: [rail("x")] }) as object),
      vkeys: { zkJwtVkeyHash: L2("2") },
    }
    expect(parseManifestEnvelope(old).contracts.claimFpc.address).toBe(L2("5"))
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
