import { join } from "path"
import { createHash } from "crypto"
import { mkdtempSync, writeFileSync } from "fs"
import { tmpdir } from "os"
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

  it("orders local blobs, manifest, version profile and current pointer", () => {
    const doc = stagingDoc()
    const versionId = doc.current
    const blob = JSON.stringify({ artifact: "fixture" })
    const artifactSha = createHash("sha256").update(blob).digest("hex")
    const manifestBody =
      JSON.stringify(
        {
          schemaVersion: "1",
          profileId: doc.profileId,
          versionId,
          classes: {
            [`0x${"1".repeat(64)}`]: {
              name: "sipaBroadcaster",
              artifact: { sha256: artifactSha },
            },
          },
        },
        null,
        2,
      ) + "\n"
    doc.versions[versionId].artifactManifestSha256 = createHash("sha256")
      .update(manifestBody)
      .digest("hex")
    const dir = mkdtempSync(join(tmpdir(), "artifact-publish-test-"))
    const profilePath = join(writeProfilesDir([doc]), `${doc.profileId}.json`)
    const manifestPath = join(dir, `${versionId}.json`)
    const blobPath = join(dir, `${artifactSha}.json`)
    writeFileSync(manifestPath, manifestBody)
    writeFileSync(blobPath, blob)

    const result = plan({
      profilePath,
      stamp: false,
      artifactManifestPaths: [manifestPath],
      artifactBlobPaths: [blobPath],
    })

    expect(result.objects.map((object) => object.key)).toEqual([
      `artifacts/v5/${artifactSha}.json`,
      `artifacts/v5/${versionId}.json`,
      `profiles/v5/${versionId}.json`,
      "profiles/v5/current.json",
    ])
    expect(result.objects.slice(0, 3).every((object) => object.immutable)).toBe(true)
    expect(result.objects[3].immutable).toBe(false)
    expect(result.objects.every((object) => /^[0-9a-f]{64}$/.test(object.sha256))).toBe(true)
    expect(result.requiredArtifactObjects).toEqual([])
  })

  it("takes checksum-only entries and refuses any named URL", () => {
    const doc = stagingDoc()
    const versionId = doc.current
    const sha = "a".repeat(64)
    const write = (artifact: Record<string, string>) => {
      const body = JSON.stringify({
        schemaVersion: "1",
        profileId: doc.profileId,
        versionId,
        classes: { [`0x${"1".repeat(64)}`]: { name: "sipaBroadcaster", artifact } },
      })
      doc.versions[versionId].artifactManifestSha256 = createHash("sha256")
        .update(body)
        .digest("hex")
      const dir = mkdtempSync(join(tmpdir(), "artifact-url-test-"))
      const manifestPath = join(dir, `${versionId}.json`)
      writeFileSync(manifestPath, body)
      return {
        profilePath: join(writeProfilesDir([doc]), `${doc.profileId}.json`),
        stamp: false,
        artifactManifestPaths: [manifestPath],
      }
    }
    expect(plan(write({ sha256: sha })).requiredArtifactObjects).toEqual([
      { key: `artifacts/v5/${sha}.json` },
    ])
    expect(() =>
      plan(write({ sha256: sha, url: `https://cdn.staging.zk.money/artifacts/v5/${sha}.json` })),
    ).toThrow(/names a URL/)
  })

  it("requires exact profile/manifest checksum agreement", () => {
    const doc = stagingDoc()
    const versionId = doc.current
    doc.versions[versionId].artifactManifestSha256 = "f".repeat(64)
    const dir = mkdtempSync(join(tmpdir(), "artifact-publish-test-"))
    const manifestPath = join(dir, `${versionId}.json`)
    writeFileSync(
      manifestPath,
      JSON.stringify({
        schemaVersion: "1",
        profileId: doc.profileId,
        versionId,
        classes: {},
      }),
    )
    expect(() =>
      plan({
        profilePath: join(writeProfilesDir([doc]), `${doc.profileId}.json`),
        stamp: false,
        artifactManifestPaths: [manifestPath],
      }),
    ).toThrow(/pins artifact manifest/)
  })

  it("stamps the profile without changing the exact manifest bytes or their pin", () => {
    const doc = stagingDoc()
    const versionId = doc.current
    const manifestBody =
      JSON.stringify(
        {
          schemaVersion: "1",
          profileId: doc.profileId,
          versionId,
          classes: {},
        },
        null,
        2,
      ) + "\n"
    const manifestSha256 = createHash("sha256").update(manifestBody).digest("hex")
    doc.versions[versionId].artifactManifestSha256 = manifestSha256
    const dir = mkdtempSync(join(tmpdir(), "artifact-stamp-test-"))
    const manifestPath = join(dir, `${versionId}.json`)
    writeFileSync(manifestPath, manifestBody)

    const result = plan({
      profilePath: join(writeProfilesDir([doc]), `${doc.profileId}.json`),
      artifactManifestPaths: [manifestPath],
    })
    const manifestObject = result.objects.find((object) => object.key.startsWith("artifacts/"))!
    const versionObject = result.objects.find(
      (object) => object.key === `profiles/v5/${versionId}.json`,
    )!

    expect(manifestObject.body).toBe(manifestBody)
    expect(manifestObject.sha256).toBe(manifestSha256)
    const publishedProfile = parseConfigProfile(JSON.parse(versionObject.body))
    expect(publishedProfile.publishedAt).toBe(NOW.toISOString())
    expect(publishedProfile.gitSha).toBe(SHA)
    expect(publishedProfile.versions[versionId].artifactManifestSha256).toBe(manifestSha256)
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

  it("checks carried artifacts exist before writing anything", async () => {
    const sha256 = createHash("sha256").update("carried").digest("hex")
    const calls: string[] = []
    const p = {
      ...plan(),
      requiredArtifactObjects: [{ key: `artifacts/v5/${sha256}.json` }],
    }
    const s3 = {
      send: async (command: unknown) => {
        const { input, constructor } = command as {
          input: { Key?: string }
          constructor: { name: string }
        }
        calls.push(`${constructor.name}:${input.Key}`)
        return {}
      },
    }
    await executePublish(p, { s3 })
    expect(calls[0]).toBe(`HeadObjectCommand:artifacts/v5/${sha256}.json`)
    expect(calls[1]).toMatch(/^PutObjectCommand:/)

    const missing = { send: async () => Promise.reject(new Error("NotFound")) }
    await expect(executePublish(p, { s3: missing })).rejects.toThrow("NotFound")
  })
})

describe("the OHTTP pin", () => {
  const PIN = {
    gatewayOrigin: "https://gateway.example",
    keyConfigs: "AAAA",
    relays: [
      { name: "vendor", url: "https://relay.example/", independent: true },
      { name: "standin", url: "https://standin.example/", independent: false },
    ],
  }
  const pinDir = (pin: unknown = PIN) => {
    const dir = mkdtempSync(join(tmpdir(), "ohttp-pin-"))
    writeFileSync(join(dir, `${STAGING_PROFILE_ID}.json`), JSON.stringify(pin))
    return dir
  }
  const withBlock = (ohttp: unknown) => {
    const doc = { ...stagingDoc(), ohttp }
    return join(writeProfilesDir([doc]), `${STAGING_PROFILE_ID}.json`)
  }
  const published = (p: ReturnType<typeof plan>) =>
    p.objects.map((o) => parseConfigProfile(JSON.parse(o.body)).ohttp)

  it.each<[string, Partial<Parameters<typeof planPublish>[0]>, unknown]>([
    ["embeds the committed pin", {}, PIN],
    [
      "carries the document's relay pick over",
      { profilePath: withBlock({ ...PIN, relay: "standin" }) },
      { ...PIN, relay: "standin" },
    ],
    [
      "replaces a stale block with the pin, and a pick with --ohttp-relay",
      {
        profilePath: withBlock({ ...PIN, gatewayOrigin: "https://old.example", relay: "standin" }),
        ohttpRelay: "vendor",
      },
      { ...PIN, relay: "vendor" },
    ],
  ])("%s", (_, overrides, block) => {
    const p = plan({ ohttpPinDir: pinDir(), ...overrides })
    expect(published(p)).toEqual(p.objects.map(() => block))
  })

  it("publishes no block for a profile with no committed pin", () => {
    const p = plan({
      profilePath: withBlock(PIN),
      ohttpPinDir: mkdtempSync(join(tmpdir(), "none-")),
    })
    expect(published(p)).toEqual(p.objects.map(() => undefined))
  })

  it.each<[string, Partial<Parameters<typeof planPublish>[0]>, RegExp]>([
    ["a pick the pin lacks", { ohttpPinDir: pinDir(), ohttpRelay: "elsewhere" }, /not in the list/],
    [
      "a pick with no pin",
      { ohttpPinDir: mkdtempSync(join(tmpdir(), "none-")), ohttpRelay: "vendor" },
      /not committed/,
    ],
    ["an invalid pin", { ohttpPinDir: pinDir({ ...PIN, relays: [] }) }, /staging-v5\.json: /],
  ])("refuses %s", (_, overrides, message) => {
    expect(() => plan(overrides)).toThrow(message)
  })
})
