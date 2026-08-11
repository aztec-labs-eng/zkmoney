import { describe, expect, it } from "vitest"
import { parseConfigProfile } from "../src/schema.ts"
import { DEFAULT_PROFILES_DIR, loadProfilesDir, ProfileLoadError } from "../src/profiles.ts"
import { testnetDoc, writeProfilesDir } from "./helpers.ts"

describe("shipped profiles", () => {
  it("every committed profile document validates strictly", () => {
    const profiles = loadProfilesDir(DEFAULT_PROFILES_DIR)
    expect(profiles.size).toBeGreaterThan(0)
    expect([...profiles.keys()]).toContain("testnet")
  })
})

describe("document rules", () => {
  it("rejects a canonical pointer that names no band, and an empty bands map", () => {
    const doc = testnetDoc()
    doc.canonical = "no-such-band"
    expect(() => parseConfigProfile(doc)).toThrow(/canonical/)

    const empty = testnetDoc()
    empty.bands = {}
    expect(() => parseConfigProfile(empty)).toThrow(/bands|canonical/)
  })

  it("pins l1ChainId to the network enum", () => {
    const doc = testnetDoc()
    doc.shared.l1ChainId = 1
    expect(() => parseConfigProfile(doc)).toThrow(/l1ChainId/)
  })

  it("requires expiresAt on ephemeral profiles, after publishedAt", () => {
    const doc = testnetDoc()
    doc.class = "ephemeral"
    expect(() => parseConfigProfile(doc)).toThrow(/expiresAt/)
    doc.expiresAt = "2020-01-01T00:00:00Z"
    expect(() => parseConfigProfile(doc)).toThrow(/expiresAt/)
    doc.expiresAt = "2030-01-01T00:00:00Z"
    doc.shared.l1RpcUrl = "http://localhost:8545"
    expect(() => parseConfigProfile(doc)).not.toThrow()
  })

  it("requires https everywhere on non-ephemeral profiles", () => {
    const doc = testnetDoc()
    doc.bands[doc.canonical].nodeUrl = "http://localhost:8080"
    expect(() => parseConfigProfile(doc)).toThrow(/https/)

    const paylink = testnetDoc()
    paylink.shared.paylinkDomain = "http://paylink.test.zk.money"
    expect(() => parseConfigProfile(paylink)).toThrow(/https/)
  })

  it("unknown or missing class: strict rejects, client degrades to ephemeral", () => {
    const doc = testnetDoc()
    doc.class = "preview"
    expect(() => parseConfigProfile(doc, "strict")).toThrow()
    doc.expiresAt = "2030-01-01T00:00:00Z"
    expect(parseConfigProfile(doc, "client").class).toBe("ephemeral")
    delete doc.class
    expect(parseConfigProfile(doc, "client").class).toBe("ephemeral")
  })

  it("rejects unknown top-level keys and wrong schemaVersion", () => {
    const extra = testnetDoc()
    extra.contractServiceVersion = "0.0.3"
    expect(() => parseConfigProfile(extra)).toThrow()
    const versioned = testnetDoc()
    versioned.schemaVersion = "2"
    expect(() => parseConfigProfile(versioned)).toThrow()
  })
})

describe("contracts map", () => {
  it("requires classId but not address, so a class-only contract is representable", () => {
    const doc = testnetDoc()
    const band = doc.bands[doc.canonical]

    // paylinks have no canonical instance — class-only is the normal case.
    expect(band.contracts.paylinkDirect.address).toBeUndefined()
    expect(() => parseConfigProfile(doc)).not.toThrow()

    delete band.contracts.sponsorFPC.classId
    expect(() => parseConfigProfile(doc)).toThrow(/classId/)
  })

  it("rejects a band with no contracts", () => {
    const doc = testnetDoc()
    doc.bands[doc.canonical].contracts = {}
    expect(() => parseConfigProfile(doc)).toThrow(/no contracts/)
  })

  it("lets key sets differ per band", () => {
    const doc = testnetDoc()
    // v4 predates claimFpc; the v5 band carries it.
    expect(doc.bands.v4.contracts.claimFpc).toBeUndefined()
    expect(doc.bands.v5.contracts.claimFpc.classId).toMatch(/^0x[0-9a-f]{64}$/)
    expect(() => parseConfigProfile(doc)).not.toThrow()
  })

  it("carries opaque per-contract meta through validation unchanged", () => {
    const doc = testnetDoc()
    const shipped = doc.bands[doc.canonical].contracts.claimFpc.meta.policyManifest
    // Nested, non-string payload: the schema must not flatten or reject it.
    expect(Array.isArray(shipped.entries)).toBe(true)

    const parsed = parseConfigProfile(doc)
    expect(parsed.bands[parsed.canonical]!.contracts.claimFpc!.meta!.policyManifest).toEqual(shipped)
  })
})

describe("file layer", () => {
  it("filename must equal <profileId>.json", () => {
    const dir = writeProfilesDir([testnetDoc()], ["renamed.json"])
    expect(() => loadProfilesDir(dir)).toThrow(ProfileLoadError)
  })
})
