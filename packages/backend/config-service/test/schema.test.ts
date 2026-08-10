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

describe("file layer", () => {
  it("filename must equal <profileId>.json", () => {
    const dir = writeProfilesDir([testnetDoc()], ["renamed.json"])
    expect(() => loadProfilesDir(dir)).toThrow(ProfileLoadError)
  })
})
