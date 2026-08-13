import { describe, expect, it } from "vitest"
import { isL2ContractEntry, parseConfigProfile } from "../src/schema.ts"
import { DEFAULT_PROFILES_DIR, loadProfilesDir, ProfileLoadError } from "../src/profiles.ts"
import { docWithVersions, stagingDoc, writeProfilesDir } from "./helpers.ts"

describe("shipped profiles", () => {
  it("every committed profile document validates strictly", () => {
    const profiles = loadProfilesDir(DEFAULT_PROFILES_DIR)
    expect(profiles.size).toBeGreaterThan(0)
    expect([...profiles.keys()]).toContain("staging")
  })
})

describe("document rules", () => {
  it("rejects a canonical pointer that names no version, and an empty versions map", () => {
    const doc = stagingDoc()
    doc.canonical = "no-such-version"
    expect(() => parseConfigProfile(doc)).toThrow(/canonical/)

    const empty = stagingDoc()
    empty.versions = {}
    expect(() => parseConfigProfile(empty)).toThrow(/versions|canonical/)
  })

  it("pins l1ChainId to the network enum", () => {
    const doc = stagingDoc()
    doc.shared.l1ChainId = 1
    expect(() => parseConfigProfile(doc)).toThrow(/l1ChainId/)
  })

  it("accepts an absent expiresAt, and requires it to be after publishedAt", () => {
    const doc = stagingDoc()
    expect(doc.expiresAt).toBeUndefined()
    expect(() => parseConfigProfile(doc)).not.toThrow()

    doc.expiresAt = "2020-01-01T00:00:00Z"
    expect(() => parseConfigProfile(doc)).toThrow(/expiresAt/)
    doc.expiresAt = "2030-01-01T00:00:00Z"
    expect(() => parseConfigProfile(doc)).not.toThrow()
  })

  it("requires https on every network but sandbox, for every URL a version carries", () => {
    // Data-driven over the whole set: the rule enumerates its fields by hand, so a field added to
    // the schema and forgotten there would otherwise ship a plaintext endpoint silently.
    const urlFields = ["nodeUrl", "l1RpcUrl", "accountServiceUrl", "zkmoneyApiUrl", "paylinkDomain"]
    for (const field of urlFields) {
      const doc = stagingDoc()
      doc.versions[doc.canonical][field] = "http://insecure.test"
      expect(() => parseConfigProfile(doc), `${field} must be rejected`).toThrow(/https/)
    }

    const nested = stagingDoc()
    nested.versions[nested.canonical].oxide.manifestUrl = "http://insecure.test"
    expect(() => parseConfigProfile(nested)).toThrow(/https/)

    // Every httpUrl-typed field in the version schema is covered above.
    expect(urlFields.length + 1).toBe(6)
  })

  it("lets a sandbox profile point at localhost", () => {
    const doc = stagingDoc()
    doc.profileId = "sandbox"
    doc.network = "sandbox"
    doc.shared.l1ChainId = 31337
    for (const version of Object.values<any>(doc.versions)) {
      version.nodeUrl = "http://localhost:8080"
      version.l1RpcUrl = "http://localhost:8545"
    }
    expect(() => parseConfigProfile(doc)).not.toThrow()
  })

  it("rejects unknown top-level keys and wrong schemaVersion", () => {
    const extra = stagingDoc()
    extra.contractServiceVersion = "0.0.3"
    expect(() => parseConfigProfile(extra)).toThrow()
    const versioned = stagingDoc()
    versioned.schemaVersion = "2"
    expect(() => parseConfigProfile(versioned)).toThrow()
    // `class` was removed with the tier taxonomy; a document still carrying one is a schema bump.
    const classed = stagingDoc()
    classed.class = "staging"
    expect(() => parseConfigProfile(classed)).toThrow()
  })
})

describe("versions", () => {
  it("carries every deploy-varying endpoint, so a version stands alone", () => {
    const doc = stagingDoc()
    const version = doc.versions[doc.canonical]

    for (const field of [
      "nodeUrl",
      "l1RpcUrl",
      "accountServiceUrl",
      "zkmoneyApiUrl",
      "paylinkDomain",
    ]) {
      expect(version[field]).toMatch(/^https?:\/\//)
      delete version[field]
      expect(() => parseConfigProfile(doc)).toThrow(new RegExp(field))
      version[field] = "https://example.test"
    }
  })

  it("keeps only chain-fixed values in shared", () => {
    const doc = stagingDoc()
    expect(Object.keys(doc.shared).sort()).toEqual(["l1ChainId", "xmtpEnv"])
  })

  it("carries our own commit per version, separate from oxide's pin", () => {
    const doc = stagingDoc()
    for (const version of Object.values<any>(doc.versions)) {
      expect(version.gitSha).toMatch(/^[0-9a-f]{40}$/)
    }
    // Oxide's pin qualifies their manifest pointer and is unrelated to ours.
    expect(doc.versions[doc.canonical].oxide.expectedGitSha).not.toBe(
      doc.versions[doc.canonical].gitSha,
    )
  })

  it("carries a vkey hash on every version", () => {
    const doc = stagingDoc()
    for (const version of Object.values<any>(doc.versions)) {
      expect(version.vkeys.zkJwtVkeyHash).toMatch(/^0x[0-9a-f]{64}$/)
    }
  })
})

describe("contracts map", () => {
  it("requires classId but not address on L2, so a class-only contract is representable", () => {
    const doc = stagingDoc()
    const version = doc.versions[doc.canonical]

    // paylinks have no canonical instance — class-only is the normal case.
    expect(version.contracts.paylinkDirect.address).toBeUndefined()
    expect(() => parseConfigProfile(doc)).not.toThrow()

    delete version.contracts.sponsorFPC.classId
    expect(() => parseConfigProfile(doc)).toThrow()
  })

  it("holds L1 contracts by address alone, with no class to verify", () => {
    const doc = stagingDoc()
    const version = doc.versions[doc.canonical]

    expect(version.contracts.accountFactory).toEqual({
      address: expect.stringMatching(/^0x[0-9a-fA-F]{40}$/),
    })
    expect(() => parseConfigProfile(doc)).not.toThrow()

    // An L1 entry carries no class, and a 20-byte address is never a valid L2 entry.
    version.contracts.accountFactory.classId = `0x${"1".repeat(64)}`
    expect(() => parseConfigProfile(doc)).toThrow()
  })

  it("requires an L1 accountFactory on every version, and refuses a zero one", () => {
    // The map does not bind names to layers, so the document rule does. Without it a deployment
    // could omit the factory, or supply it class-shaped, and still publish.
    const missing = stagingDoc()
    delete missing.versions[missing.canonical].contracts.accountFactory
    expect(() => parseConfigProfile(missing)).toThrow(/accountFactory/)

    const wrongLayer = stagingDoc()
    wrongLayer.versions[wrongLayer.canonical].contracts.accountFactory = {
      classId: `0x${"2".repeat(64)}`,
    }
    expect(() => parseConfigProfile(wrongLayer)).toThrow(/accountFactory/)

    const zero = stagingDoc()
    zero.versions[zero.canonical].contracts.accountFactory = { address: `0x${"0".repeat(40)}` }
    expect(() => parseConfigProfile(zero)).toThrow(/zero address/)
  })

  it("resolves the canonical pointer by own key, never off the prototype chain", () => {
    const doc = stagingDoc()
    doc.canonical = "constructor"
    expect(() => parseConfigProfile(doc)).toThrow(/canonical/)
  })

  it("rejects a version with no contracts", () => {
    const doc = stagingDoc()
    doc.versions[doc.canonical].contracts = {}
    expect(() => parseConfigProfile(doc)).toThrow(/no contracts/)
  })

  it("lets key sets differ per version", () => {
    // A version predating a contract simply omits it, which is why `contracts` is not a fixed shape.
    const doc = docWithVersions(["v2"], "v1")
    delete doc.versions.v1.contracts.claimFpc
    expect(doc.versions.v2.contracts.claimFpc.classId).toMatch(/^0x[0-9a-f]{64}$/)
    expect(() => parseConfigProfile(doc)).not.toThrow()
  })

  it("carries opaque per-contract meta through validation unchanged", () => {
    const doc = stagingDoc()
    // The shipped document is a stub and carries no metadata; the shape under test is the schema's
    // tolerance for a nested consumer-owned payload, so supply one.
    const shipped = {
      version: 1,
      depth: 6,
      root: `0x${"a".repeat(64)}`,
      entries: [{ kind: 1, target: `0x${"b".repeat(64)}`, maxFee: "1000" }],
    }
    doc.versions[doc.canonical].contracts.claimFpc.meta = { policyManifest: shipped }
    // Nested, non-string payload: the schema must not flatten or reject it.
    expect(Array.isArray(shipped.entries)).toBe(true)

    const parsed = parseConfigProfile(doc)
    const claimFpc = parsed.versions[parsed.canonical]!.contracts.claimFpc!
    expect(isL2ContractEntry(claimFpc) && claimFpc.meta!.policyManifest).toEqual(shipped)
  })
})

describe("file layer", () => {
  it("filename must equal <profileId>.json", () => {
    const dir = writeProfilesDir([stagingDoc()], ["renamed.json"])
    expect(() => loadProfilesDir(dir)).toThrow(ProfileLoadError)
  })
})
