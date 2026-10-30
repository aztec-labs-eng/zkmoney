import { readFileSync } from "fs"
import { join, resolve } from "path"
import { describe, expect, it } from "vitest"
import { claimFpcPolicyManifest } from "../src/claimFpcPolicy.ts"
import { loadProfileFile, ProfileLoadError } from "../src/profiles.ts"
import { STAGING_PROFILE_ID, stagingDoc, writeProfilesDir } from "./helpers.ts"

type Verdict = "accept" | "reject"

/** The vectors the sdk's reader is tested against; `publish` marks a check only the wallet makes. */
const { vectors } = JSON.parse(
  readFileSync(
    resolve(__dirname, "../../../sdk/test/fixtures/claimFpcPolicyManifestParity.json"),
    "utf8",
  ),
) as { vectors: { label: string; wallet: Verdict; publish?: Verdict; manifest: unknown }[] }

const vector = (label: string) => vectors.find((v) => v.label === label)!.manifest
const READABLE = vector("the live prod-v6 manifest")
const PRE_RAILS = vector("the pre-rails version-1 manifest")

describe("publish check against the wallet's policy-manifest vectors", () => {
  for (const { label, wallet, publish = wallet, manifest } of vectors) {
    it(`${publish}s ${label}`, () => {
      expect(claimFpcPolicyManifest.safeParse(manifest).success).toBe(publish === "accept")
    })
  }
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

  it("refuses a retired list that is not a list, or names no address", () => {
    expect(load((fpc) => (fpc.meta.retired = {}))).toThrow(/meta\.retired/)
    expect(
      load((fpc) => (fpc.meta.retired = [{ address: "0x1", policyManifest: READABLE }])),
    ).toThrow(/meta\.retired\.0\.address/)
  })

  it("loads retired generations the wallet can ride", () => {
    const retired = { address: `0x${"1".repeat(64)}`, policyManifest: READABLE }
    expect(load((fpc) => (fpc.meta.retired = [retired]))).not.toThrow()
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
