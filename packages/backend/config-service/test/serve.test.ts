import { writeFileSync } from "fs"
import { join } from "path"
import { afterEach, describe, expect, it } from "vitest"
import { createConfigServiceApp } from "../src/serve.ts"
import { stagingDoc, writeProfilesDir, listen, type RunningApp } from "./helpers.ts"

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

    const res = await fetch(`${running.baseUrl}/profiles/staging.json`)
    expect(res.status).toBe(200)
    expect(res.headers.get("content-type")).toContain("application/json")
    expect(await res.json()).toEqual(doc)
  })

  it("refuses to boot on an invalid document", () => {
    const bad = stagingDoc()
    bad.canonical = "no-such-version"
    const dir = writeProfilesDir([bad])
    expect(() => createConfigServiceApp({ profilesDir: dir })).toThrow(/canonical/)
  })

  it("404s a path-traversal profile name", async () => {
    const dir = writeProfilesDir([stagingDoc()])
    running = await listen(createConfigServiceApp({ profilesDir: dir }))
    expect((await fetch(`${running.baseUrl}/profiles/..%2Fstaging.json`)).status).toBe(404)
  })

  it("re-validates per request: in-place edits are served, invalid edits are a 500", async () => {
    const doc = stagingDoc()
    const dir = writeProfilesDir([doc])
    running = await listen(createConfigServiceApp({ profilesDir: dir }))

    doc.canonical = Object.keys(doc.versions).find((v) => v !== doc.canonical)!
    writeFileSync(join(dir, "staging.json"), JSON.stringify(doc))
    const fetched = await (await fetch(`${running.baseUrl}/profiles/staging.json`)).json()
    expect(fetched.canonical).toBe(doc.canonical)

    doc.shared.l2 = {}
    writeFileSync(join(dir, "staging.json"), JSON.stringify(doc))
    expect((await fetch(`${running.baseUrl}/profiles/staging.json`)).status).toBe(500)
  })
})
