import { join } from "path"
import { describe, expect, it } from "vitest"
import { planPublish } from "../src/publish.ts"
import { parseConfigProfile } from "@obsidion/config-client"
import {
  STAGING_PROFILE_ID,
  STAGING_PROFILE_PATH,
  stagingDoc,
  writeProfilesDir,
} from "./helpers.ts"

const NOW = new Date("2026-08-08T12:00:00Z")
const SHA = "a".repeat(40)

describe("planPublish", () => {
  it("stamps publishedAt + gitSha, plans one version object plus current.json, and every body validates", () => {
    const plan = planPublish({
      profilePath: STAGING_PROFILE_PATH,
      bucket: "b",
      generation: "v5",
      distributionId: "D1",
      gitSha: SHA,
      now: () => NOW,
    })
    const [versionId] = Object.keys(plan.profile.versions)
    expect(plan.objects.map((o) => o.key)).toEqual([
      `profiles/v5/${versionId}.json`,
      "profiles/v5/current.json",
    ])
    expect(plan.invalidationPaths).toEqual(["/profiles/v5/current.json"])
    expect(plan.invalidationCallerReference).toMatch(
      /^config-service-staging-v5-2026-08-08T12:00:00\.000Z-[0-9a-f]{12}$/,
    )
    expect(plan.invalidationCallerReference).not.toBe(
      "config-service-staging-v5-2026-08-08T12:00:00.000Z",
    )
    expect(plan.contentType).toBe("application/json")
    expect(plan.objects[0].cacheControl).toContain("max-age=60")
    expect(plan.objects[0].cacheControl).toContain("must-revalidate")
    expect(plan.objects[0].cacheControl).not.toContain("immutable")
    expect(plan.objects[1].cacheControl).toContain("max-age=60")
    expect(plan.profile.publishedAt).toBe(NOW.toISOString())
    expect(plan.profile.gitSha).toBe(SHA)
    for (const o of plan.objects) expect(() => parseConfigProfile(JSON.parse(o.body))).not.toThrow()
  })

  it("refuses to plan an invalid document", () => {
    const doc = stagingDoc()
    doc.shared.l1ChainId = 1
    const dir = writeProfilesDir([doc])
    expect(() =>
      planPublish({
        profilePath: join(dir, `${STAGING_PROFILE_ID}.json`),
        bucket: "b",
        generation: "v5",
        gitSha: SHA,
      }),
    ).toThrow(/l1ChainId/)
  })
})
