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

    // A cutover is an appended version plus a moved pointer, and it reaches consumers through a
    // live edit — so both halves have to survive one.
    const live = doc.current
    const next = "9.9.9"
    expect(doc.versions[next]).toBeUndefined()
    doc.versions[next] = JSON.parse(JSON.stringify(doc.versions[live]))
    doc.current = next
    writeFileSync(join(dir, PROFILE_FILE), JSON.stringify(doc))
    const fetched = await (await fetch(`${running.baseUrl}/profiles/${PROFILE_FILE}`)).json()
    expect(Object.keys(fetched.versions)).toEqual([live, next])
    expect(fetched.current).toBe(next)

    // A pointer left naming a version an edit removed is exactly the state the membership check
    // exists to catch, and per-request validation is what catches it after boot. The error must
    // name the field and the dangling id, or the operator is left diffing the document by hand.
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
})
