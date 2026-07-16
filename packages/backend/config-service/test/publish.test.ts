import { afterEach, beforeEach, describe, expect, it } from "vitest"
import { mkdtemp, readFile, rm } from "fs/promises"
import { existsSync } from "fs"
import { tmpdir } from "os"
import { fileURLToPath } from "url"
import { join } from "path"
import { parseTarget, publishConfig } from "../publish.ts"
import { parseConfigDocument } from "@obsidion/config-registry/schema"
import { ConfigRegistryClient } from "@obsidion/config-registry/client"

const ENTRY = fileURLToPath(new URL("../entries/staging.json", import.meta.url))

let root: string
beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), "config-service-test-"))
})
afterEach(async () => {
  await rm(root, { recursive: true, force: true })
})

describe("parseTarget", () => {
  it("parses s3 targets with and without prefix", () => {
    expect(parseTarget("s3://bucket")).toEqual({ kind: "s3", bucket: "bucket", prefix: "" })
    expect(parseTarget("s3://bucket/a/b/")).toEqual({ kind: "s3", bucket: "bucket", prefix: "a/b" })
  })

  it("treats anything else as a directory", () => {
    expect(parseTarget("./out")).toEqual({ kind: "dir", root: "./out" })
  })

  it("rejects an empty s3 bucket", () => {
    expect(() => parseTarget("s3://")).toThrow(/invalid s3 target/)
  })
})

describe("publishConfig to a directory", () => {
  it("writes snapshot + pointer with publish metadata, starting at sequence 1", async () => {
    const now = () => new Date("2026-07-15T12:00:00.000Z")
    const result = await publishConfig({ entryPath: ENTRY, target: root, now })

    expect(result.snapshotKey).toBe("v1/staging/1.json")
    expect(result.pointerKey).toBe("v1/staging.json")

    const pointer = parseConfigDocument(
      JSON.parse(await readFile(join(root, "v1/staging.json"), "utf8")),
    )
    const snapshot = parseConfigDocument(
      JSON.parse(await readFile(join(root, "v1/staging/1.json"), "utf8")),
    )
    expect(pointer).toEqual(snapshot)
    expect(pointer.sequence).toBe(1)
    expect(pointer.publishedAt).toBe("2026-07-15T12:00:00.000Z")
    expect(pointer.env).toBe("staging")
  })

  it("bumps the sequence from the current pointer and keeps prior snapshots", async () => {
    await publishConfig({ entryPath: ENTRY, target: root })
    const second = await publishConfig({ entryPath: ENTRY, target: root })
    expect(second.document.sequence).toBe(2)
    expect(existsSync(join(root, "v1/staging/1.json"))).toBe(true)
    expect(existsSync(join(root, "v1/staging/2.json"))).toBe(true)
  })

  it("asserts --env against the entry", async () => {
    await expect(publishConfig({ entryPath: ENTRY, target: root, env: "prod" })).rejects.toThrow(
      /does not match/,
    )
  })

  it("refuses an unreadable pointer unless --sequence is explicit", async () => {
    const io = {
      readObject: async () => "not json",
      writeObject: async () => {},
      invalidate: async () => {},
    }
    await expect(publishConfig({ entryPath: ENTRY, target: root, io })).rejects.toThrow(
      /--sequence/,
    )
    const forced = await publishConfig({ entryPath: ENTRY, target: root, io, sequence: 9 })
    expect(forced.document.sequence).toBe(9)
  })

  it("dry-run validates and reports without writing", async () => {
    const result = await publishConfig({ entryPath: ENTRY, target: root, dryRun: true })
    expect(result.document.sequence).toBe(1)
    expect(existsSync(join(root, "v1/staging.json"))).toBe(false)
  })
})

describe("publish → consume round-trip", () => {
  it("a ConfigRegistryClient can consume what publishConfig produced", async () => {
    await publishConfig({ entryPath: ENTRY, target: root })

    // fetch impl that serves the published directory the way the CDN would
    const fetchImpl: typeof fetch = async (url) => {
      const path = join(root, new URL(String(url)).pathname)
      return new Response(await readFile(path, "utf8"), {
        status: 200,
        headers: { etag: '"test"' },
      })
    }

    const client = new ConfigRegistryClient({
      endpointUrl: "https://config.test/v1/staging.json",
      fetchImpl,
      expected: { env: "staging", chainId: "11155111", l1Network: "sepolia" },
    })
    const doc = await client.fetch()
    expect(doc.sequence).toBe(1)
    expect(doc.profiles.v4?.oxide?.manifestUrl).toMatch(/^https:/)
  })
})
