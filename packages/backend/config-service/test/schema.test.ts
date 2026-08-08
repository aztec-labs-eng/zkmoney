import { writeFileSync } from "fs"
import { describe, expect, it } from "vitest"
import { parseConfigProfile } from "../src/schema.ts"
import { DEFAULT_PROFILES_DIR, loadProfileFile, loadProfilesDir, ProfileLoadError } from "../src/profiles.ts"
import { TESTNET_PROFILE_PATH, testnetDoc, writeProfilesDir } from "./helpers.ts"

describe("shipped profiles", () => {
  it("every committed profile document validates strictly", () => {
    const profiles = loadProfilesDir(DEFAULT_PROFILES_DIR)
    expect(profiles.size).toBeGreaterThan(0)
    expect([...profiles.keys()]).toContain("testnet")
  })

  it("testnet: canonical band is v5 and v4 stays served for the exit path", () => {
    const { profile } = loadProfileFile(TESTNET_PROFILE_PATH)
    expect(profile.canonical).toBe("v5")
    expect(Object.keys(profile.bands).sort()).toEqual(["v4", "v5"])
    expect(profile.bands.v5.rollupVersion).toBe("1821665230")
    expect(profile.bands.v4.l1.exitSubsidyManager).toBeDefined()
  })
})

describe("document rules", () => {
  it("rejects empty strings anywhere a value is expected", () => {
    for (const mutate of [
      (d: any) => (d.shared.googleClientId = ""),
      (d: any) => (d.bands.v5.l2.adminAccount = ""),
      (d: any) => (d.bands.v5.oxide.stack = ""),
      (d: any) => (d.shared.l1.token = ""),
    ]) {
      const doc = testnetDoc()
      mutate(doc)
      expect(() => parseConfigProfile(doc)).toThrow()
    }
  })

  it("rejects l2 under shared — L2 contracts are per-band by definition", () => {
    const doc = testnetDoc()
    doc.shared.l2 = { adminAccount: doc.bands.v5.l2.adminAccount }
    expect(() => parseConfigProfile(doc)).toThrow(/unrecognized key|l2/i)
  })

  it("rejects a canonical pointer that names no band", () => {
    const doc = testnetDoc()
    doc.canonical = "v6"
    expect(() => parseConfigProfile(doc)).toThrow(/canonical/)
  })

  it("rejects an empty bands map", () => {
    const doc = testnetDoc()
    doc.bands = {}
    expect(() => parseConfigProfile(doc)).toThrow(/bands|canonical/)
  })

  it("pins l1ChainId to the network enum", () => {
    const doc = testnetDoc()
    doc.shared.l1ChainId = 1
    expect(() => parseConfigProfile(doc)).toThrow(/l1ChainId/)
  })

  it("network is a closed enum — an ephemeral env is a new profile, not a new network", () => {
    const doc = testnetDoc()
    doc.network = "preview-7"
    expect(() => parseConfigProfile(doc)).toThrow()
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
    doc.bands.v5.nodeUrl = "http://localhost:8080"
    expect(() => parseConfigProfile(doc)).toThrow(/https/)
  })

  it("rejects unknown class in strict mode; client mode degrades it to ephemeral", () => {
    const doc = testnetDoc()
    doc.class = "preview"
    expect(() => parseConfigProfile(doc, "strict")).toThrow()
    doc.expiresAt = "2030-01-01T00:00:00Z"
    expect(parseConfigProfile(doc, "client").class).toBe("ephemeral")
  })

  it("client mode treats a missing class as ephemeral", () => {
    const doc = testnetDoc()
    delete doc.class
    doc.expiresAt = "2030-01-01T00:00:00Z"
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

  it("rejects malformed addresses and rollup versions", () => {
    for (const mutate of [
      (d: any) => (d.bands.v5.l1.portal = "0x1234"),
      (d: any) => (d.bands.v5.l2.adminAccount = d.bands.v5.l1.portal),
      (d: any) => (d.bands.v5.rollupVersion = "v5"),
      (d: any) => (d.bands.v5.pins = { expectedGitSha: "5e839cdb" }),
    ]) {
      const doc = testnetDoc()
      mutate(doc)
      expect(() => parseConfigProfile(doc)).toThrow()
    }
  })
})

describe("file layer", () => {
  it("filename must equal <profileId>.json", () => {
    const dir = writeProfilesDir([testnetDoc()], ["renamed.json"])
    expect(() => loadProfilesDir(dir)).toThrow(ProfileLoadError)
  })

  it("invalid JSON fails loudly with the file path", () => {
    const dir = writeProfilesDir([])
    writeFileSync(`${dir}/broken.json`, "{")
    expect(() => loadProfilesDir(dir)).toThrow(/invalid JSON/)
  })
})
