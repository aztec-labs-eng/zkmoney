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

  it("refuses to boot on an invalid document", () => {
    const bad = testnetDoc()
    bad.canonical = "no-such-band"
    const dir = writeProfilesDir([bad])
    expect(() => createConfigServiceApp({ profilesDir: dir })).toThrow(/canonical/)
  })

  it("404s a path-traversal profile name", async () => {
    const dir = writeProfilesDir([testnetDoc()])
    running = await listen(createConfigServiceApp({ profilesDir: dir }))
    expect((await fetch(`${running.baseUrl}/profiles/..%2Ftestnet.json`)).status).toBe(404)
  })

  it("re-validates per request: in-place edits are served, invalid edits are a 500", async () => {
    const doc = testnetDoc()
    const dir = writeProfilesDir([doc])
    running = await listen(createConfigServiceApp({ profilesDir: dir }))

    doc.canonical = Object.keys(doc.bands).find((b) => b !== doc.canonical)!
    writeFileSync(join(dir, "testnet.json"), JSON.stringify(doc))
    const fetched = await (await fetch(`${running.baseUrl}/profiles/testnet.json`)).json()
    expect(fetched.canonical).toBe(doc.canonical)

    doc.shared.l2 = {}
    writeFileSync(join(dir, "testnet.json"), JSON.stringify(doc))
    expect((await fetch(`${running.baseUrl}/profiles/testnet.json`)).status).toBe(500)
  })
})
