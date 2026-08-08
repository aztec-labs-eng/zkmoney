import { join } from "path"
import { describe, expect, it } from "vitest"
import { executePublish, planPublish } from "../src/publish.ts"
import { parseConfigProfile } from "../src/schema.ts"
import { TESTNET_PROFILE_PATH, testnetDoc, writeProfilesDir } from "./helpers.ts"

const NOW = new Date("2026-08-08T12:00:00Z")
const SHA = "a".repeat(40)

describe("planPublish", () => {
  it("stamps publishedAt + gitSha and the result still validates strictly", () => {
    const plan = planPublish({
      profilePath: TESTNET_PROFILE_PATH,
      bucket: "b",
      distributionId: "D1",
      gitSha: SHA,
      now: () => NOW,
    })
    expect(plan.key).toBe("profiles/testnet.json")
    expect(plan.invalidationPaths).toEqual(["/profiles/testnet.json"])
    expect(plan.contentType).toBe("application/json")
    expect(plan.cacheControl).toContain("max-age=60")
    expect(plan.profile.publishedAt).toBe(NOW.toISOString())
    expect(plan.profile.gitSha).toBe(SHA)
    expect(() => parseConfigProfile(JSON.parse(plan.body))).not.toThrow()
  })

  it("--no-stamp publishes the document as committed", () => {
    const plan = planPublish({ profilePath: TESTNET_PROFILE_PATH, bucket: "b", stamp: false })
    expect(plan.profile.gitSha).toBeUndefined()
    expect(plan.profile.publishedAt).toBe("2026-08-08T00:00:00Z")
  })

  it("refuses to plan an invalid document", () => {
    const doc = testnetDoc()
    doc.canonical = "v9"
    const dir = writeProfilesDir([doc])
    expect(() => planPublish({ profilePath: join(dir, "testnet.json"), bucket: "b", gitSha: SHA })).toThrow(
      /canonical/,
    )
  })
})

describe("executePublish", () => {
  it("puts the object and invalidates exactly the profile path", async () => {
    const plan = planPublish({
      profilePath: TESTNET_PROFILE_PATH,
      bucket: "config-bucket",
      distributionId: "DIST123",
      gitSha: SHA,
      now: () => NOW,
    })
    const sent: any[] = []
    await executePublish(plan, {
      s3: { send: async (cmd: any) => void sent.push(cmd) } as any,
      cloudfront: { send: async (cmd: any) => void sent.push(cmd) } as any,
    })
    expect(sent).toHaveLength(2)
    const [put, invalidate] = sent
    expect(put.input).toMatchObject({
      Bucket: "config-bucket",
      Key: "profiles/testnet.json",
      ContentType: "application/json",
    })
    expect(JSON.parse(put.input.Body).profileId).toBe("testnet")
    expect(invalidate.input.DistributionId).toBe("DIST123")
    expect(invalidate.input.InvalidationBatch.Paths.Items).toEqual(["/profiles/testnet.json"])
  })

  it("skips invalidation when no distribution is configured", async () => {
    const plan = planPublish({ profilePath: TESTNET_PROFILE_PATH, bucket: "b", gitSha: SHA, now: () => NOW })
    const sent: any[] = []
    await executePublish(plan, { s3: { send: async (cmd: any) => void sent.push(cmd) } as any })
    expect(sent).toHaveLength(1)
  })
})
