import { writeFileSync } from "fs"
import { join } from "path"
import { afterEach, describe, expect, it } from "vitest"
import { createConfigServiceApp } from "../src/serve.ts"
import { testnetDoc, writeProfilesDir, listen, type RunningApp } from "./helpers.ts"

let running: RunningApp | undefined
afterEach(async () => {
  await running?.close()
  running = undefined
})

describe("config-service dev server", () => {
  it("serves a validated profile document byte-for-byte", async () => {
    const doc = testnetDoc()
    const dir = writeProfilesDir([doc])
    running = await listen(createConfigServiceApp({ profilesDir: dir }))

    const res = await fetch(`${running.baseUrl}/profiles/testnet.json`)
    expect(res.status).toBe(200)
    expect(res.headers.get("content-type")).toContain("application/json")
    expect(await res.json()).toEqual(doc)
  })

  it("health lists the boot-validated profile ids", async () => {
    const dir = writeProfilesDir([testnetDoc()])
    running = await listen(createConfigServiceApp({ profilesDir: dir }))
    const health = await (await fetch(`${running.baseUrl}/health`)).json()
    expect(health).toEqual({ ok: true, service: "config-service", profiles: ["testnet"] })
  })

  it("refuses to boot on an invalid document", () => {
    const bad = testnetDoc()
    bad.canonical = "v9"
    const dir = writeProfilesDir([bad])
    expect(() => createConfigServiceApp({ profilesDir: dir })).toThrow(/canonical/)
  })

  it("404s unknown profiles and non-profile paths — no catch-all payload", async () => {
    const dir = writeProfilesDir([testnetDoc()])
    running = await listen(createConfigServiceApp({ profilesDir: dir }))
    for (const path of ["/profiles/mainnet.json", "/profiles/..%2Ftestnet.json", "/anything", "/"]) {
      const res = await fetch(`${running.baseUrl}${path}`)
      expect(res.status, path).toBe(404)
    }
  })

  it("returns 500, not stale data, when a document is edited into an invalid state", async () => {
    const doc = testnetDoc()
    const dir = writeProfilesDir([doc])
    running = await listen(createConfigServiceApp({ profilesDir: dir }))

    doc.shared.l2 = {}
    writeFileSync(join(dir, "testnet.json"), JSON.stringify(doc))
    const res = await fetch(`${running.baseUrl}/profiles/testnet.json`)
    expect(res.status).toBe(500)
  })

  it("re-reads edited documents in place (sandbox launcher rewrites)", async () => {
    const doc = testnetDoc()
    const dir = writeProfilesDir([doc])
    running = await listen(createConfigServiceApp({ profilesDir: dir }))

    doc.canonical = "v4"
    writeFileSync(join(dir, "testnet.json"), JSON.stringify(doc))
    const fetched = await (await fetch(`${running.baseUrl}/profiles/testnet.json`)).json()
    expect(fetched.canonical).toBe("v4")
  })

  it("serves the oxide sandbox manifest passthrough on the preserved route path", async () => {
    const dir = writeProfilesDir([testnetDoc()])
    const manifestPath = join(writeProfilesDir([]), "oxide-sandbox-manifest.json")
    writeFileSync(manifestPath, JSON.stringify({ schemaVersion: 2 }))
    running = await listen(createConfigServiceApp({ profilesDir: dir, oxideSandboxManifestPath: manifestPath }))
    const res = await fetch(`${running.baseUrl}/oxide/sandbox.json`)
    expect(res.status).toBe(200)
    expect(await res.json()).toEqual({ schemaVersion: 2 })

    const unset = createConfigServiceApp({ profilesDir: dir })
    const second = await listen(unset)
    try {
      expect((await fetch(`${second.baseUrl}/oxide/sandbox.json`)).status).toBe(404)
    } finally {
      await second.close()
    }
  })
})
