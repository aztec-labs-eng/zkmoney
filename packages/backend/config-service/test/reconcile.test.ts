import { describe, expect, it } from "vitest"
import { reconcileProfile } from "../src/reconcile.ts"
import type { DeploymentRelease } from "../src/releaseRecords.ts"
import { parseConfigProfile } from "../src/schema.ts"
import { docWithVersions, stagingDoc } from "./helpers.ts"

const SHA = "a".repeat(40)
const CLASS = `0x${"1".repeat(64)}`
const ADDRESS = `0x${"2".repeat(64)}`
const HASH = `0x${"3".repeat(64)}`
const AT = "2026-08-13T10:00:00Z"

function release(overrides: Partial<DeploymentRelease> = {}): DeploymentRelease {
  return {
    sourceCommit: SHA,
    target: "staging",
    profileId: "staging",
    network: "testnet",
    plan: { infra: true, backendServices: [], contracts: ["adminAccount"] },
    components: {
      infra: { facts: { "services/account-service/url": "https://account.new.zk.money" }, recordedAt: AT },
      backend: {},
      contracts: { adminAccount: { address: ADDRESS, classId: CLASS, artifactHash: HASH, recordedAt: AT } },
    },
    createdAt: AT,
    updatedAt: AT,
    ...overrides,
  }
}

describe("reconcileProfile", () => {
  it("allocates the next version, overlays the deployment, and leaves canonical alone", () => {
    const profile = parseConfigProfile(stagingDoc())
    const result = reconcileProfile({ profile, release: release(), now: () => new Date(AT) })

    expect(result.action).toBe("allocated")
    expect(result.versionId).toBe("v2")
    expect(result.profile.canonical).toBe(profile.canonical)

    const version = result.profile.versions.v2
    expect(version.accountServiceUrl).toBe("https://account.new.zk.money")
    expect(version.contracts.adminAccount).toEqual({ address: ADDRESS, classId: CLASS })
    // Everything not deployed is inherited from the version that was canonical.
    expect(version.nodeUrl).toBe(profile.versions[profile.canonical].nodeUrl)
    expect(version.gitSha).toBe(SHA)
    expect(version.releaseEnv).toBe("staging")
    expect(version.releaseDigest).toBe(result.digest)
  })

  it("never projects deploy evidence into the client document", () => {
    const result = reconcileProfile({ profile: parseConfigProfile(stagingDoc()), release: release() })
    const entry = result.profile.versions.v2.contracts.adminAccount as Record<string, unknown>
    expect(entry.artifactHash).toBeUndefined()
    expect(entry.recordedAt).toBeUndefined()
  })

  it("takes contract meta from the release, not the previous version", () => {
    const withMeta = release({
      components: {
        infra: { facts: {}, recordedAt: AT },
        backend: {},
        contracts: {
          adminAccount: {
            address: ADDRESS,
            classId: CLASS,
            artifactHash: HASH,
            meta: { policyRoot: "0xfresh" },
            recordedAt: AT,
          },
        },
      },
    })
    const doc = stagingDoc()
    doc.versions[doc.canonical].contracts.adminAccount = {
      address: ADDRESS,
      classId: CLASS,
      meta: { policyRoot: "0xstale" },
    }
    const result = reconcileProfile({ profile: parseConfigProfile(doc), release: withMeta })
    expect((result.profile.versions.v2.contracts.adminAccount as Record<string, unknown>).meta).toEqual({
      policyRoot: "0xfresh",
    })
  })

  it("refuses to silently lose meta the profile already carried", () => {
    const doc = stagingDoc()
    doc.versions[doc.canonical].contracts.adminAccount = {
      address: ADDRESS,
      classId: CLASS,
      meta: { policyRoot: "0xabc" },
    }
    // Inheriting would describe the previous deployment; dropping would lose config. Neither is
    // allowed to happen quietly.
    expect(() => reconcileProfile({ profile: parseConfigProfile(doc), release: release() })).toThrow(
      /previously carried meta/,
    )
  })

  it("is idempotent: the same release publishes once", () => {
    const first = reconcileProfile({ profile: parseConfigProfile(stagingDoc()), release: release() })
    const second = reconcileProfile({ profile: first.profile, release: release() })
    expect(second.action).toBe("unchanged")
    expect(second.versionId).toBe("v2")
    expect(Object.keys(second.profile.versions)).toEqual(Object.keys(first.profile.versions))
  })

  it("keeps the newest five versions plus canonical, however old canonical is", () => {
    // canonical deliberately older than the keep window
    const doc = docWithVersions(["v5", "v6", "v7", "v8", "v9"], "v4")
    const result = reconcileProfile({ profile: parseConfigProfile(doc), release: release(), keep: 5 })

    expect(result.versionId).toBe("v10")
    expect(Object.keys(result.profile.versions).sort()).toEqual(["v10", "v4", "v6", "v7", "v8", "v9"])
    expect(result.retired).toEqual(["v1", "v5"])
    // Retiring what consumers are booting from would break every client that has not restarted.
    expect(result.profile.versions[result.profile.canonical]).toBeDefined()
  })

  it("refuses an incomplete release", () => {
    const incomplete = release({
      components: { infra: undefined, backend: {}, contracts: {} },
    })
    expect(() => reconcileProfile({ profile: parseConfigProfile(stagingDoc()), release: incomplete })).toThrow(
      /incomplete/,
    )
  })

  it("refuses an l2-instance recorded with no artifact hash", () => {
    const noHash = release({
      components: {
        infra: { facts: {}, recordedAt: AT },
        backend: {},
        contracts: { adminAccount: { address: ADDRESS, classId: CLASS, recordedAt: AT } },
      },
    })
    // Sharper than the old "facts missing": the kind says exactly which field an instance owes.
    expect(() => reconcileProfile({ profile: parseConfigProfile(stagingDoc()), release: noHash })).toThrow(
      /adminAccount \(l2-instance\) is missing artifactHash/,
    )
  })

  it("refuses a release for another profile or network", () => {
    const profile = parseConfigProfile(stagingDoc())
    expect(() => reconcileProfile({ profile, release: release({ profileId: "mainnet" }) })).toThrow(
      /does not match document/,
    )
    expect(() => reconcileProfile({ profile, release: release({ network: "mainnet" }) })).toThrow(
      /does not match profile network/,
    )
  })
})
