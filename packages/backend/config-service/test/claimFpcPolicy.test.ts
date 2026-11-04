import { readFileSync } from "fs"
import { join, resolve } from "path"
import { describe, expect, it } from "vitest"
import { claimFpcPolicyManifestSchema } from "../src/claimFpcPolicy.ts"
import { loadProfileFile, ProfileLoadError } from "../src/profiles.ts"
import { STAGING_PROFILE_ID, stagingDoc, writeProfilesDir } from "./helpers.ts"

type Verdict = "accept" | "reject"

/** The sdk reader's verdicts; `publish` overrides one where only the wallet makes the check. */
const { vectors } = JSON.parse(
  readFileSync(
    resolve(__dirname, "../../../core/test/fixtures/claimFpcPolicyManifestParity.json"),
    "utf8",
  ),
) as { vectors: { label: string; wallet: Verdict; publish?: Verdict; manifest: unknown }[] }

function vector(label: string) {
  const found = vectors.find((v) => v.label === label)
  if (!found) throw new Error(`no parity vector "${label}"`)
  return found.manifest
}
const READABLE = vector("the live prod-v6 manifest")
const PRE_RAILS = vector("the pre-rails version-1 manifest")

describe("publish check against the wallet's policy-manifest vectors", () => {
  for (const { label, wallet, publish = wallet, manifest } of vectors) {
    it(`${publish}s ${label}`, () => {
      expect(claimFpcPolicyManifestSchema.safeParse(manifest).success).toBe(publish === "accept")
    })
  }

  it("never refuses a manifest the wallet reads", () => {
    expect(vectors.filter((v) => v.wallet === "accept" && v.publish === "reject")).toEqual([])
  })
})

function load(edit: (claimFpc: any) => void) {
  const doc = stagingDoc()
  edit(doc.versions[doc.current].contracts.claimFpc)
  return () => loadProfileFile(join(writeProfilesDir([doc]), `${STAGING_PROFILE_ID}.json`))
}

describe("profile ClaimFPC policy", () => {
  it("refuses a current manifest the wallet cannot read, naming it", () => {
    const loading = load((fpc) => (fpc.meta.policyManifest = PRE_RAILS))
    expect(loading).toThrow(ProfileLoadError)
    expect(loading).toThrow(/contracts\.claimFpc\.meta\.policyManifest\.version/)
  })

  it("refuses a ClaimFPC that publishes no manifest", () => {
    expect(load((fpc) => delete fpc.meta)).toThrow(/claimFpc\.meta: .*expected object/)
  })

  it("refuses a retired generation the wallet cannot ride", () => {
    const retired = { address: `0x${"1".repeat(64)}`, policyManifest: PRE_RAILS }
    expect(load((fpc) => (fpc.meta.retired = [retired]))).toThrow(
      /meta\.retired\.0\.policyManifest\.version/,
    )
  })

  it("refuses a retired list that is not a list, or names no address the wallet parses", () => {
    expect(load((fpc) => (fpc.meta.retired = {}))).toThrow(/meta\.retired/)
    for (const address of ["0x1", `0X${"1".repeat(64)}`, `0x${"f".repeat(64)}`]) {
      expect(load((fpc) => (fpc.meta.retired = [{ address, policyManifest: READABLE }]))).toThrow(
        /meta\.retired\.0\.address/,
      )
    }
  })

  it("loads retired generations the wallet can ride", () => {
    const retired = { address: `0x${"1".repeat(64)}`, policyManifest: READABLE }
    expect(load((fpc) => (fpc.meta.retired = [retired]))).not.toThrow()
  })

  it("skips a version with no ClaimFPC, or in a schema this build does not speak", () => {
    const doc = stagingDoc()
    const noFpc = structuredClone(doc.versions[doc.current])
    delete noFpc.contracts.claimFpc
    doc.versions["0.0.1"] = noFpc
    doc.versions["0.0.2"] = { schemaVersion: "999", contracts: { claimFpc: { meta: {} } } }
    const path = join(writeProfilesDir([doc]), `${STAGING_PROFILE_ID}.json`)
    expect(() => loadProfileFile(path)).not.toThrow()
  })

  it("checks every version, not only the current one", () => {
    const doc = stagingDoc()
    const older = structuredClone(doc.versions[doc.current])
    older.contracts.claimFpc.meta.policyManifest = PRE_RAILS
    doc.versions["0.0.1"] = older
    const path = join(writeProfilesDir([doc]), `${STAGING_PROFILE_ID}.json`)
    expect(() => loadProfileFile(path)).toThrow(/versions\.0\.0\.1\.contracts\.claimFpc/)
  })
})
