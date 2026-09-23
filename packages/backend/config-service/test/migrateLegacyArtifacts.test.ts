import { createHash } from "crypto"
import { mkdtempSync, readFileSync, writeFileSync } from "fs"
import { tmpdir } from "os"
import { join } from "path"
import { describe, expect, it } from "vitest"
import {
  executeLegacyArtifactMigration,
  planLegacyArtifactMigration,
} from "../src/migrateLegacyArtifacts.ts"

function fixture() {
  const body = JSON.stringify({ artifact: "legacy" })
  const sha256 = createHash("sha256").update(body).digest("hex")
  const dir = mkdtempSync(join(tmpdir(), "legacy-artifact-test-"))
  const manifestPath = join(dir, "0.5.0.json")
  writeFileSync(
    manifestPath,
    JSON.stringify({
      schemaVersion: "1",
      profileId: "prod-v5",
      versionId: "0.5.0",
      classes: {
        [`0x${"1".repeat(64)}`]: {
          name: "sipaBroadcaster",
          artifact: {
            url: `https://cdn.zk.money/artifacts/v5/${sha256}.json`,
            sha256,
          },
        },
      },
    }),
  )
  return { body, sha256, manifestPath }
}

describe("legacy artifact migration", () => {
  it("turns the verified 18-blob production closure into a generation-scoped migration plan", () => {
    const evidence = JSON.parse(
      readFileSync(
        new URL("./fixtures/legacy-production-artifact-closure.json", import.meta.url),
        "utf8",
      ),
    ) as {
      totalBytes: number
      classes: Array<{ classId: string; name: string; sha256: string; bytes: number }>
    }
    const dir = mkdtempSync(join(tmpdir(), "legacy-production-artifact-test-"))
    const manifestPath = join(dir, "0.5.1.json")
    writeFileSync(
      manifestPath,
      JSON.stringify({
        schemaVersion: "1",
        profileId: "prod-v5",
        versionId: "0.5.1",
        classes: Object.fromEntries(
          evidence.classes.map(({ classId, name, sha256 }) => [
            classId,
            {
              name,
              artifact: {
                url: `https://cdn.zk.money/artifacts/v5/${sha256}.json`,
                sha256,
              },
            },
          ]),
        ),
      }),
    )

    const items = planLegacyArtifactMigration([manifestPath], "v5")
    expect(evidence.totalBytes).toBe(43_375_902)
    expect(evidence.classes.reduce((total, item) => total + item.bytes, 0)).toBe(
      evidence.totalBytes,
    )
    expect(items).toHaveLength(18)
    expect(new Set(items.map((item) => item.sha256))).toHaveLength(18)
    expect(items.every((item) => item.targetKey === `artifacts/v5/${item.sha256}.json`)).toBe(true)
  })

  it("plans the legacy-to-generation key copy from a reviewed manifest", () => {
    const { sha256, manifestPath } = fixture()
    expect(planLegacyArtifactMigration([manifestPath], "v5")).toEqual([
      {
        sha256,
        sourceKey: `artifacts/${sha256}.json`,
        targetKey: `artifacts/v5/${sha256}.json`,
      },
    ])
  })

  it("verifies source bytes and writes the target create-only", async () => {
    const { body, sha256, manifestPath } = fixture()
    const calls: Array<{ name: string; input: Record<string, unknown> }> = []
    const s3 = {
      send: async (command: unknown) => {
        const { input, constructor } = command as {
          input: Record<string, unknown>
          constructor: { name: string }
        }
        calls.push({ name: constructor.name, input })
        if (constructor.name === "GetObjectCommand") {
          return { Body: { transformToString: async () => body } }
        }
        return {}
      },
    }
    await executeLegacyArtifactMigration(
      planLegacyArtifactMigration([manifestPath], "v5"),
      "bucket",
      s3,
    )
    expect(calls.map((call) => call.name)).toEqual(["GetObjectCommand", "PutObjectCommand"])
    expect(calls[1]?.input).toMatchObject({
      Key: `artifacts/v5/${sha256}.json`,
      IfNoneMatch: "*",
      Body: body,
    })
  })

  it("refuses changed legacy bytes before the target write", async () => {
    const { manifestPath } = fixture()
    let wrote = false
    const s3 = {
      send: async (command: unknown) => {
        const name = (command as { constructor: { name: string } }).constructor.name
        if (name === "PutObjectCommand") wrote = true
        return { Body: { transformToString: async () => "changed" } }
      },
    }
    await expect(
      executeLegacyArtifactMigration(
        planLegacyArtifactMigration([manifestPath], "v5"),
        "bucket",
        s3,
      ),
    ).rejects.toThrow(/differs/)
    expect(wrote).toBe(false)
  })

  it("accepts an exact existing target on retry and rejects different bytes", async () => {
    const { body, manifestPath } = fixture()
    const items = planLegacyArtifactMigration([manifestPath], "v5")
    const s3 = (targetBody: string) => ({
      send: async (command: unknown) => {
        const { input, constructor } = command as {
          input: { Key?: string }
          constructor: { name: string }
        }
        if (constructor.name === "GetObjectCommand") {
          return {
            Body: {
              transformToString: async () =>
                input.Key === items[0]?.sourceKey ? body : targetBody,
            },
          }
        }
        throw Object.assign(new Error("412"), { name: "PreconditionFailed" })
      },
    })

    await expect(executeLegacyArtifactMigration(items, "bucket", s3(body))).resolves.toBeUndefined()
    await expect(executeLegacyArtifactMigration(items, "bucket", s3("different"))).rejects.toThrow(
      /different content/,
    )
  })
})
