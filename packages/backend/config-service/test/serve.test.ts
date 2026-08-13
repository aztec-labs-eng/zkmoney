import { writeFileSync } from "fs"
import { join } from "path"
import { afterEach, describe, expect, it } from "vitest"
import { createConfigServiceApp } from "../src/serve.ts"
import { STAGING_PROFILE_ID, stagingDoc, writeProfilesDir, listen, type RunningApp } from "./helpers.ts"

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

    // An appended version is how a cutover reaches consumers, so it must survive a live edit.
    doc.versions.v2 = JSON.parse(JSON.stringify(doc.versions.v1))
    writeFileSync(join(dir, PROFILE_FILE), JSON.stringify(doc))
    const fetched = await (await fetch(`${running.baseUrl}/profiles/${PROFILE_FILE}`)).json()
    expect(Object.keys(fetched.versions)).toEqual(["v1", "v2"])

    doc.shared.l2 = {}
    writeFileSync(join(dir, PROFILE_FILE), JSON.stringify(doc))
    expect((await fetch(`${running.baseUrl}/profiles/${PROFILE_FILE}`)).status).toBe(500)
  })
})
