import { describe, expect, it } from "vitest"
import { promoteVersion } from "../src/promote.ts"
import { parseConfigProfile } from "../src/schema.ts"
import { stagingDoc } from "./helpers.ts"

const AT = "2026-08-13T10:00:00Z"

function withVersions(ids: string[], canonical: string) {
  const doc = stagingDoc()
  const template = doc.versions[doc.canonical]
  for (const id of ids) doc.versions[id] ??= JSON.parse(JSON.stringify(template))
  doc.canonical = canonical
  return parseConfigProfile(doc)
}

describe("promoteVersion", () => {
  it("moves canonical and changes nothing else", () => {
    const profile = withVersions(["v6"], "v5")
    const result = promoteVersion({ profile, version: "v6", now: () => new Date(AT) })

    expect(result.action).toBe("promoted")
    expect(result.from).toBe("v5")
    expect(result.profile.canonical).toBe("v6")
    // The versions themselves are untouched — a cutover is one field.
    expect(result.profile.versions.v5).toEqual(profile.versions.v5)
    expect(result.profile.versions.v6).toEqual(profile.versions.v6)
  })

  it("is a no-op when the version is already canonical", () => {
    const profile = withVersions(["v6"], "v6")
    expect(promoteVersion({ profile, version: "v6" }).action).toBe("unchanged")
  })

  it("refuses a version that is not published", () => {
    const profile = withVersions(["v6"], "v5")
    expect(() => promoteVersion({ profile, version: "v9" })).toThrow(/not in profile/)
    // A caller-supplied name must not reach the prototype chain.
    expect(() => promoteVersion({ profile, version: "constructor" })).toThrow(/not in profile/)
  })

  it("retires what the move stopped protecting", () => {
    // v4 survived only because it was canonical; promoting past it lets the window close.
    const profile = withVersions(["v6", "v7", "v8", "v9", "v10"], "v4")
    const result = promoteVersion({ profile, version: "v10", keep: 5 })

    expect(result.profile.canonical).toBe("v10")
    expect(result.retired).toEqual(["v4", "v5"])
    expect(Object.keys(result.profile.versions).sort()).toEqual(["v10", "v6", "v7", "v8", "v9"])
  })

  it("never retires the version it is promoting to", () => {
    const profile = withVersions(["v6", "v7", "v8", "v9", "v10"], "v10")
    const result = promoteVersion({ profile, version: "v6", keep: 1 })
    expect(result.profile.versions.v6).toBeDefined()
    expect(result.profile.canonical).toBe("v6")
  })
})
