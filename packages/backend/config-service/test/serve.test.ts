import { mkdtempSync, writeFileSync } from "fs"
import { tmpdir } from "os"
import { join } from "path"
import { afterEach, describe, expect, it } from "vitest"
import { createConfigServiceApp } from "../src/serve.ts"
import {
  STAGING_PROFILE_ID,
  stagingDoc,
  writeProfilesDir,
  listen,
  type RunningApp,
} from "./helpers.ts"

const PROFILE_FILE = `${STAGING_PROFILE_ID}.json`

let running: RunningApp | undefined
afterEach(async () => {
  await running?.close()
  running = undefined
})

describe("config-service dev server", () => {
  it("serves a validated profile document byte-for-byte", async () => {
    const doc = stagingDoc()
    const dir = writeProfilesDir([doc])
    running = await listen(createConfigServiceApp({ profilesDir: dir }))

    const res = await fetch(`${running.baseUrl}/profiles/${PROFILE_FILE}`)
    expect(res.status).toBe(200)
    expect(res.headers.get("content-type")).toContain("application/json")
    expect(await res.json()).toEqual(doc)
  })

  it("refuses to boot on an invalid document", () => {
    const bad = stagingDoc()
    bad.shared.l1ChainId = 1
    const dir = writeProfilesDir([bad])
    expect(() => createConfigServiceApp({ profilesDir: dir })).toThrow(/l1ChainId/)
  })

  it("404s a path-traversal profile name", async () => {
    const dir = writeProfilesDir([stagingDoc()])
    running = await listen(createConfigServiceApp({ profilesDir: dir }))
    expect((await fetch(`${running.baseUrl}/profiles/..%2F${PROFILE_FILE}`)).status).toBe(404)
  })

  it("re-validates per request: in-place edits are served, invalid edits are a 500", async () => {
    const doc = stagingDoc()
    const dir = writeProfilesDir([doc])
    running = await listen(createConfigServiceApp({ profilesDir: dir }))

    const live = doc.current
    const next = "9.9.9"
    expect(doc.versions[next]).toBeUndefined()
    doc.versions[next] = JSON.parse(JSON.stringify(doc.versions[live]))
    doc.current = next
    writeFileSync(join(dir, PROFILE_FILE), JSON.stringify(doc))
    const fetched = await (await fetch(`${running.baseUrl}/profiles/${PROFILE_FILE}`)).json()
    expect(Object.keys(fetched.versions)).toEqual([live, next])
    expect(fetched.current).toBe(next)

    delete doc.versions[next]
    writeFileSync(join(dir, PROFILE_FILE), JSON.stringify(doc))
    const dangling = await fetch(`${running.baseUrl}/profiles/${PROFILE_FILE}`)
    expect(dangling.status).toBe(500)
    const body = (await dangling.json()) as { error: string }
    expect(body.error).toContain("current")
    expect(body.error).toContain(next)

    doc.current = live
    doc.shared.l2 = {}
    writeFileSync(join(dir, PROFILE_FILE), JSON.stringify(doc))
    expect((await fetch(`${running.baseUrl}/profiles/${PROFILE_FILE}`)).status).toBe(500)
  })

  it("refuses to serve a manifest published since the sandbox profile pinned it", async () => {
    const entry = { version: "v5", portal: "0xabc", timestamp: "2026-08-14T00:00:00Z" }
    const manifest = { schemaVersion: "3", versions: { v5: { current: entry } } }

    const profile = sandboxProfile({
      manifestUrl: "http://localhost:8083/oxide/sandbox.json",
      stack: "v5",
      expectedEntryTimestamp: entry.timestamp,
    })

    const dir = writeProfilesDir([profile])
    // Outside the profiles dir: the boot scan parses every .json there as a profile.
    const manifestPath = join(mkdtempSync(join(tmpdir(), "oxide-manifest-")), "sandbox.json")
    writeFileSync(manifestPath, JSON.stringify(manifest))
    running = await listen(
      createConfigServiceApp({ profilesDir: dir, oxideSandboxManifestPath: manifestPath }),
    )

    // Coherent pair serves; an equivalent spelling of the same instant is not a mismatch.
    expect((await fetch(`${running.baseUrl}/oxide/sandbox.json`)).status).toBe(200)
    manifest.versions.v5.current = { ...entry, timestamp: "2026-08-14T00:00:00.000+00:00" }
    writeFileSync(manifestPath, JSON.stringify(manifest))
    expect((await fetch(`${running.baseUrl}/oxide/sandbox.json`)).status).toBe(200)

    // A sandbox redeploy restamps the entry, so the pair now spans two bring-ups — refused rather
    // than serving a profile whose contracts belong to the old one.
    manifest.versions.v5.current = { ...entry, portal: "0xdef", timestamp: "2026-08-15T00:00:00Z" }
    writeFileSync(manifestPath, JSON.stringify(manifest))
    const stale = await fetch(`${running.baseUrl}/oxide/sandbox.json`)
    expect(stale.status).toBe(500)
    expect(((await stale.json()) as { error: string }).error).toContain("regenerate")
  })
})

describe("/oxide/sandbox.v4.json", () => {
  it("serves the v4 document beside the v3 one and refuses it when the pinned entry moved", async () => {
    const PORTAL = "0x4444444444444444444444444444444444444444"
    const entry = {
      schemaVersion: "1",
      label: "v5",
      portal: PORTAL,
      updatedAt: "2026-08-14T00:00:00Z",
    }
    const v4 = { schemaVersion: "4", deployments: [entry] }

    const profile = sandboxProfile({
      manifestUrl: "http://localhost:8083/oxide/sandbox.v4.json",
      stack: "v5",
      portal: PORTAL,
      expectedEntryTimestamp: entry.updatedAt,
    })

    const dir = writeProfilesDir([profile])
    const manifestDir = mkdtempSync(join(tmpdir(), "oxide-manifest-"))
    const manifestPath = join(manifestDir, "sandbox.json")
    writeFileSync(manifestPath, JSON.stringify({ schemaVersion: "3", versions: {} }))
    writeFileSync(join(manifestDir, "sandbox.v4.json"), JSON.stringify(v4))
    running = await listen(
      createConfigServiceApp({ profilesDir: dir, oxideSandboxManifestPath: manifestPath }),
    )

    const served = await fetch(`${running.baseUrl}/oxide/sandbox.v4.json`)
    expect(served.status).toBe(200)
    expect((await served.json()).deployments[0].portal).toBe(PORTAL)

    writeFileSync(
      join(manifestDir, "sandbox.v4.json"),
      JSON.stringify({
        schemaVersion: "4",
        deployments: [{ ...entry, updatedAt: "2026-08-15T00:00:00Z" }],
      }),
    )
    const stale = await fetch(`${running.baseUrl}/oxide/sandbox.v4.json`)
    expect(stale.status).toBe(500)
    expect(((await stale.json()) as { error: string }).error).toContain(PORTAL)
  })
})

function sandboxProfile(oxide: Record<string, unknown>) {
  const profile = stagingDoc()
  profile.profileId = "sandbox"
  profile.network = "sandbox"
  profile.shared.l1ChainId = 31337
  const version = profile.versions[profile.current]
  for (const field of [
    "nodeUrl",
    "l1RpcUrl",
    "accountServiceUrl",
    "zkmoneyApiUrl",
    "paylinkDomain",
  ]) {
    version[field] = "http://localhost:1"
  }
  version.oxide = oxide
  return profile
}
