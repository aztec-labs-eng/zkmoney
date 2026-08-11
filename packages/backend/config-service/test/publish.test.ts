import { join } from "path"
import { describe, expect, it } from "vitest"
import { planPublish } from "../src/publish.ts"
import { parseConfigProfile } from "@obsidion/config-service"
import { STAGING_PROFILE_PATH, stagingDoc, writeProfilesDir } from "./helpers.ts"

const NOW = new Date("2026-08-08T12:00:00Z")
const SHA = "a".repeat(40)

describe("planPublish", () => {
  it("stamps publishedAt + gitSha and the result still validates strictly", () => {
    const plan = planPublish({
      profilePath: STAGING_PROFILE_PATH,
      bucket: "b",
      distributionId: "D1",
      gitSha: SHA,
      now: () => NOW,
    })
    expect(plan.key).toBe("profiles/staging.json")
    expect(plan.invalidationPaths).toEqual(["/profiles/staging.json"])
    expect(plan.contentType).toBe("application/json")
    expect(plan.cacheControl).toContain("max-age=60")
    expect(plan.profile.publishedAt).toBe(NOW.toISOString())
    expect(plan.profile.gitSha).toBe(SHA)
    expect(() => parseConfigProfile(JSON.parse(plan.body))).not.toThrow()
  })

  it("refuses to plan an invalid document", () => {
    const doc = stagingDoc()
    doc.canonical = "no-such-version"
    const dir = writeProfilesDir([doc])
    expect(() => planPublish({ profilePath: join(dir, "staging.json"), bucket: "b", gitSha: SHA })).toThrow(
      /canonical/,
    )
  })
})
