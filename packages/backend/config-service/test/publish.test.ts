import { join } from "path"
import { describe, expect, it } from "vitest"
import { executePublish, planPublish } from "../src/publish.ts"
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
    gitSha: SHA,
    now: () => NOW,
    ...overrides,
  })

describe("planPublish", () => {
  it("stamps publishedAt + gitSha, plans one version object plus current.json, and every body validates", () => {
    const p = plan({ distributionId: "D1" })
    const [versionId] = Object.keys(p.profile.versions)
    expect(p.objects.map((o) => o.key)).toEqual([
      `profiles/v5/${versionId}.json`,
      "profiles/v5/current.json",
    ])
    expect(p.invalidationPaths).toEqual(["/profiles/v5/current.json"])
    expect(p.invalidationCallerReference).toMatch(
      /^config-service-staging-v5-2026-08-08T12:00:00\.000Z-[0-9a-f]{12}$/,
    )
    expect(p.invalidationCallerReference).not.toBe(
      "config-service-staging-v5-2026-08-08T12:00:00.000Z",
    )
    expect(p.contentType).toBe("application/json")
    expect(p.objects[0].cacheControl).toContain("max-age=60")
    expect(p.objects[0].cacheControl).toContain("must-revalidate")
    expect(p.objects[0].cacheControl).not.toContain("immutable")
    expect(p.objects[1].cacheControl).toContain("max-age=60")
    expect(p.profile.publishedAt).toBe(NOW.toISOString())
    expect(p.profile.gitSha).toBe(SHA)
    for (const o of p.objects) expect(() => parseConfigProfile(JSON.parse(o.body))).not.toThrow()
  })

  // The migration path: a legacy multi-version document explodes into one self-naming object per version.
  it("explodes every version into its own document, each naming itself, with its commit as metadata", () => {
    const doc = stagingDoc()
    const [liveId] = Object.keys(doc.versions)
    doc.versions["0.0.1"] = { ...doc.versions[liveId], gitSha: "c".repeat(40) }
    const p = plan({
      profilePath: join(writeProfilesDir([doc]), `${STAGING_PROFILE_ID}.json`),
      stamp: false,
    })

    const [live, older, current] = p.objects
    expect(older.key).toBe("profiles/v5/0.0.1.json")
    expect(older.metadata).toEqual({ gitsha: "c".repeat(40) })
    expect(live.metadata).toEqual({ gitsha: doc.versions[liveId].gitSha })
    expect(current.body).toBe(live.body)
    const olderDoc = parseConfigProfile(JSON.parse(older.body))
    expect(olderDoc.current).toBe("0.0.1")
    expect(Object.keys(olderDoc.versions)).toEqual(["0.0.1"])
  })

  it("refuses to plan an invalid document", () => {
    const doc = stagingDoc()
    doc.shared.l1ChainId = 1
    const dir = writeProfilesDir([doc])
    expect(() => plan({ profilePath: join(dir, `${STAGING_PROFILE_ID}.json`) })).toThrow(
      /l1ChainId/,
    )
  })
})

describe("executePublish", () => {
  // What makes re-running the migration safe: a version object already in the store must hold our bytes.
  it("tolerates an existing version object with identical bytes and refuses one that differs", async () => {
    const p = plan()
    const [version] = p.objects
    const s3 = (existing: string) => ({
      send: async (cmd: unknown) => {
        const { input, constructor } = cmd as {
          input: Record<string, unknown>
          constructor: { name: string }
        }
        if (constructor.name === "GetObjectCommand")
          return { Body: { transformToString: async () => existing } }
        if (input.IfNoneMatch === "*" && input.Key === version.key) {
          throw Object.assign(new Error("412"), { name: "PreconditionFailed" })
        }
        return {}
      },
    })
    await expect(executePublish(p, { s3: s3(version.body) })).resolves.toBeUndefined()
    await expect(
      executePublish(p, { s3: s3(version.body.replace("nodeUrl", "nodeURL")) }),
    ).rejects.toThrow(/immutable/)
  })
})
