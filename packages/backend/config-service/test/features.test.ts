import { mkdtempSync, writeFileSync } from "fs"
import { tmpdir } from "os"
import { join, resolve } from "path"
import { COMMITTED_FEATURES_DIR } from "@obsidion/config-client/bake"
import { afterEach, describe, expect, it } from "vitest"
import { DEFAULT_FEATURES_DIR, loadFeaturesDir, loadFeaturesFile } from "../src/features.ts"
import { planFeaturesPublish } from "../src/publishFeatures.ts"
import { createConfigServiceApp } from "../src/serve.ts"
import {
  STAGING_PROFILE_ID,
  listen,
  stagingDoc,
  writeProfilesDir,
  type RunningApp,
} from "./helpers.ts"

function featuresDoc(profileId = "staging-v6", features: object = {}): any {
  return { schemaVersion: "1", profileId, network: "testnet", features }
}

function writeFeaturesDir(docs: any[], names?: string[]): string {
  const dir = mkdtempSync(join(tmpdir(), "config-service-features-"))
  docs.forEach((doc, i) =>
    writeFileSync(join(dir, names?.[i] ?? `${doc.profileId}.json`), JSON.stringify(doc, null, 2)),
  )
  return dir
}

let running: RunningApp | undefined
afterEach(async () => {
  await running?.close()
  running = undefined
})

describe("features documents", () => {
  it("commits only documents that pass the strict checks", () => {
    expect(() => loadFeaturesDir(DEFAULT_FEATURES_DIR)).not.toThrow()
  })

  it("sits where a page's build bakes them from", () => {
    expect(resolve(COMMITTED_FEATURES_DIR)).toBe(DEFAULT_FEATURES_DIR)
  })

  it.each<[string, any, string, RegExp]>([
    ["a file not named for its profile", featuresDoc(), "dev-v6.json", /filename must equal/],
    [
      "an unknown feature",
      featuresDoc("staging-v6", { mockUnknown: {} }),
      "staging-v6.json",
      /unknown feature/,
    ],
  ])("refuses %s", (_, doc, name, message) => {
    const dir = writeFeaturesDir([doc], [name])
    expect(() => loadFeaturesFile(join(dir, name))).toThrow(message)
  })
})

describe("config-service dev server features", () => {
  const published = { ...featuresDoc(STAGING_PROFILE_ID), publishedAt: "2026-11-10T12:00:00Z" }

  it.each<[string, () => string, number, unknown]>([
    ["a committed document", () => writeFeaturesDir([published]), 200, published],
    [
      "an empty document for a served profile without one",
      () => writeFeaturesDir([]),
      200,
      featuresDoc(STAGING_PROFILE_ID),
    ],
  ])("serves %s", async (_, featuresDir, status, body) => {
    const profilesDir = writeProfilesDir([stagingDoc()])
    running = await listen(createConfigServiceApp({ profilesDir, featuresDir: featuresDir() }))
    const res = await fetch(`${running.baseUrl}/features/${STAGING_PROFILE_ID}.json`)
    expect(res.status).toBe(status)
    expect(await res.json()).toEqual(body)
  })

  it("404s a profile it does not serve", async () => {
    const app = createConfigServiceApp({
      profilesDir: writeProfilesDir([stagingDoc()]),
      featuresDir: writeFeaturesDir([]),
    })
    running = await listen(app)
    expect((await fetch(`${running.baseUrl}/features/prod-v6.json`)).status).toBe(404)
  })

  it("refuses to boot on an invalid features document", () => {
    const featuresDir = writeFeaturesDir([{ ...featuresDoc(), schemaVersion: "2" }])
    expect(() =>
      createConfigServiceApp({ profilesDir: writeProfilesDir([stagingDoc()]), featuresDir }),
    ).toThrow(/schemaVersion/)
  })
})

describe("planFeaturesPublish", () => {
  const featuresPath = join(DEFAULT_FEATURES_DIR, "staging-v6.json")
  const now = () => new Date("2026-11-10T12:00:00Z")

  it("writes the stamped document to the generation's current.json alone", () => {
    const plan = planFeaturesPublish({
      featuresPath,
      bucket: "b",
      generation: "v6",
      gitSha: "a".repeat(40),
      now,
    })
    expect(plan.objects.map((o) => [o.key, o.immutable, o.cacheControl])).toEqual([
      ["features/v6/current.json", false, "public, max-age=60, must-revalidate"],
    ])
    expect(JSON.parse(plan.objects[0]!.body)).toMatchObject({
      profileId: "staging-v6",
      publishedAt: "2026-11-10T12:00:00.000Z",
      gitSha: "a".repeat(40),
    })
    expect(plan.invalidationPaths).toEqual(["/features/v6/current.json"])
  })

  it("refuses a generation the profile is not on", () => {
    expect(() =>
      planFeaturesPublish({ featuresPath, bucket: "b", generation: "v5", gitSha: "a".repeat(40) }),
    ).toThrow(/does not belong to generation v5/)
  })
})
