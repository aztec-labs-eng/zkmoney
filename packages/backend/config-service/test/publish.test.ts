import { join } from "path"
import { describe, expect, it } from "vitest"
import { executePublish, planPublish, versionDocument } from "../src/publish.ts"
import { parseConfigProfile } from "@obsidion/config-client"
import {
  STAGING_PROFILE_ID,
  STAGING_PROFILE_PATH,
  stagingDoc,
  writeProfilesDir,
} from "./helpers.ts"

const NOW = new Date("2026-08-08T12:00:00Z")
const SHA = "a".repeat(40)

const plan = (overrides: Partial<Parameters<typeof planPublish>[0]> = {}) =>
  planPublish({
    profilePath: STAGING_PROFILE_PATH,
    bucket: "b",
    generation: "v5",
    distributionId: "D1",
    gitSha: SHA,
    now: () => NOW,
    ...overrides,
  })

/** The committed document plus a second, older version, so the explode has more than one object to write. */
function twoVersionDoc() {
  const doc = stagingDoc()
  const [liveId] = Object.keys(doc.versions)
  doc.versions["0.0.1"] = { ...doc.versions[liveId], gitSha: "c".repeat(40) }
  return { doc, liveId }
}

describe("planPublish", () => {
  it("explodes the document into one immutable object per version plus current.json and the legacy alias", () => {
    const { doc, liveId } = twoVersionDoc()
    const dir = writeProfilesDir([doc])
    const p = plan({ profilePath: join(dir, `${STAGING_PROFILE_ID}.json`) })

    expect(p.objects.map((o) => o.key)).toEqual([
      `profiles/v5/${liveId}.json`,
      "profiles/v5/0.0.1.json",
      "profiles/v5/current.json",
      `profiles/${STAGING_PROFILE_ID}.json`,
    ])
    expect(p.invalidationPaths).toEqual([
      "/profiles/v5/current.json",
      `/profiles/${STAGING_PROFILE_ID}.json`,
    ])
    expect(p.contentType).toBe("application/json")

    const [live, older, current, alias] = p.objects
    expect(live.immutable).toBe(true)
    expect(live.cacheControl).toContain("immutable")
    expect(live.metadata).toEqual({ gitsha: doc.versions[liveId].gitSha })
    expect(older.metadata).toEqual({ gitsha: "c".repeat(40) })
    expect(current.immutable).toBe(false)
    expect(current.cacheControl).toContain("max-age=60")
    expect(current.body).toBe(live.body)
    expect(alias.body).toBe(live.body)

    for (const o of p.objects) {
      const parsed = parseConfigProfile(JSON.parse(o.body))
      expect(Object.keys(parsed.versions)).toHaveLength(1)
      expect(parsed.versions[parsed.current]).toBeDefined()
    }
    expect(parseConfigProfile(JSON.parse(older.body)).current).toBe("0.0.1")
  })

  it("stamps publishedAt + gitSha on every object, and --no-stamp leaves the document as committed", () => {
    const stamped = plan()
    for (const o of stamped.objects) {
      const parsed = parseConfigProfile(JSON.parse(o.body))
      expect(parsed.publishedAt).toBe(NOW.toISOString())
      expect(parsed.gitSha).toBe(SHA)
    }
    const committed = stagingDoc()
    const raw = plan({ stamp: false })
    expect(raw.profile.publishedAt).toBe(committed.publishedAt)
    expect(raw.profile.gitSha).toBe(committed.gitSha)
  })

  it("refuses an invalid document and a malformed generation", () => {
    const doc = stagingDoc()
    doc.shared.l1ChainId = 1
    const dir = writeProfilesDir([doc])
    expect(() => plan({ profilePath: join(dir, `${STAGING_PROFILE_ID}.json`) })).toThrow(
      /l1ChainId/,
    )
    expect(() => plan({ generation: "V5/x" })).toThrow(/generation/)
  })
})

describe("versionDocument", () => {
  it("keeps the envelope, drops every other version, and names the one it keeps", () => {
    const { doc, liveId } = twoVersionDoc()
    const profile = parseConfigProfile(doc)
    const older = versionDocument(profile, "0.0.1")
    expect(older.current).toBe("0.0.1")
    expect(Object.keys(older.versions)).toEqual(["0.0.1"])
    expect(older.shared).toEqual(profile.shared)
    expect(older.profileId).toBe(profile.profileId)
    expect(versionDocument(profile, liveId).current).toBe(liveId)
    expect(() => versionDocument(profile, "9.9.9")).toThrow(/not in profile/)
  })
})

describe("executePublish", () => {
  const precondition = () => Object.assign(new Error("412"), { name: "PreconditionFailed" })
  type Sent = { input: Record<string, unknown>; constructor: { name: string } }

  function fakeS3(existing: Record<string, string>) {
    const puts: Record<string, unknown>[] = []
    const s3 = {
      send: async (cmd: unknown) => {
        const { input, constructor } = cmd as Sent
        const key = input.Key as string
        if (constructor.name === "GetObjectCommand") {
          return { Body: { transformToString: async () => existing[key] } }
        }
        puts.push(input)
        if (input.IfNoneMatch === "*" && key in existing) throw precondition()
        return {}
      },
    }
    return { s3, puts }
  }

  it("creates version objects create-only and overwrites the mutable ones", async () => {
    const p = plan()
    const { s3, puts } = fakeS3({})
    await executePublish(p, { s3, cloudfront: { send: async () => ({}) } })
    expect(puts.map((i) => [i.Key, i.IfNoneMatch])).toEqual(
      p.objects.map((o) => [o.key, o.immutable ? "*" : undefined]),
    )
    expect(puts[0].Metadata).toEqual(p.objects[0].metadata)
  })

  it("tolerates an existing version object with identical bytes and refuses one that differs", async () => {
    const p = plan({ distributionId: undefined })
    const [version] = p.objects
    const same = fakeS3({ [version.key]: version.body })
    await expect(executePublish(p, { s3: same.s3 })).resolves.toBeUndefined()
    const different = fakeS3({ [version.key]: version.body.replace("nodeUrl", "nodeURL") })
    await expect(executePublish(p, { s3: different.s3 })).rejects.toThrow(/immutable/)
  })
})
