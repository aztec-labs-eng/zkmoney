import { describe, expect, it } from "vitest"
import { readFileSync } from "fs"
import { fileURLToPath } from "url"
import {
  ConfigFetchError,
  ConfigGuardError,
  ConfigRegistryClient,
  ConfigRollbackError,
  MemoryCacheStore,
  requireProfile,
  requireService,
} from "../src/client/index.js"
import { CONFIG_SCHEMA_VERSION } from "../src/schema/index.js"

const ENDPOINT = "https://config.zk.money/v1/staging.json"

const doc = (sequence: number) => ({
  ...JSON.parse(
    readFileSync(fileURLToPath(new URL("./fixtures/staging-entry.json", import.meta.url)), "utf8"),
  ),
  schemaVersion: CONFIG_SCHEMA_VERSION,
  sequence,
  publishedAt: "2026-07-15T00:00:00.000Z",
})

type FetchStep = { status: number; body?: unknown; etag?: string; fail?: string }

/** Sequenced fake fetch; records the request headers it saw. */
function fakeFetch(steps: FetchStep[]) {
  const seenHeaders: Array<Record<string, string>> = []
  const impl: typeof fetch = async (_url, init) => {
    seenHeaders.push({ ...((init?.headers as Record<string, string>) ?? {}) })
    const step = steps.shift()
    if (!step) throw new Error("fakeFetch: no steps left")
    if (step.fail) throw new Error(step.fail)
    return new Response(step.body === undefined ? null : JSON.stringify(step.body), {
      status: step.status,
      headers: step.etag ? { etag: step.etag } : {},
    })
  }
  return { impl, seenHeaders }
}

describe("ConfigRegistryClient.fetch", () => {
  it("fetches, validates, and caches with the ETag", async () => {
    const store = new MemoryCacheStore()
    const { impl, seenHeaders } = fakeFetch([
      { status: 200, body: doc(1), etag: '"e1"' },
      { status: 304 },
    ])
    const client = new ConfigRegistryClient({ endpointUrl: ENDPOINT, fetchImpl: impl, cacheStore: store })

    const first = await client.fetch()
    expect(first.sequence).toBe(1)
    expect(seenHeaders[0]?.["if-none-match"]).toBeUndefined()

    const second = await client.fetch()
    expect(second.sequence).toBe(1)
    expect(seenHeaders[1]?.["if-none-match"]).toBe('"e1"')
  })

  it("enforces identity guards", async () => {
    const { impl } = fakeFetch([{ status: 200, body: doc(1) }])
    const client = new ConfigRegistryClient({
      endpointUrl: ENDPOINT,
      fetchImpl: impl,
      expected: { env: "prod" },
    })
    await expect(client.fetch()).rejects.toThrow(ConfigGuardError)
  })

  it("accepts matching guards", async () => {
    const { impl } = fakeFetch([{ status: 200, body: doc(1) }])
    const client = new ConfigRegistryClient({
      endpointUrl: ENDPOINT,
      fetchImpl: impl,
      expected: { env: "staging", chainId: "11155111", l1Network: "sepolia" },
    })
    await expect(client.fetch()).resolves.toBeDefined()
  })

  it("refuses a sequence rollback", async () => {
    const { impl } = fakeFetch([
      { status: 200, body: doc(5), etag: '"e5"' },
      { status: 200, body: doc(4), etag: '"e4"' },
    ])
    const client = new ConfigRegistryClient({ endpointUrl: ENDPOINT, fetchImpl: impl })
    await client.fetch()
    await expect(client.fetch()).rejects.toThrow(ConfigRollbackError)
  })

  it("wraps network failures in ConfigFetchError", async () => {
    const { impl } = fakeFetch([{ status: 0, fail: "socket hang up" }])
    const client = new ConfigRegistryClient({ endpointUrl: ENDPOINT, fetchImpl: impl })
    await expect(client.fetch()).rejects.toThrow(ConfigFetchError)
  })
})

describe("ConfigRegistryClient.load", () => {
  it("falls back to the cached document on network failure", async () => {
    const store = new MemoryCacheStore()
    const { impl } = fakeFetch([
      { status: 200, body: doc(2), etag: '"e2"' },
      { status: 0, fail: "offline" },
    ])
    const client = new ConfigRegistryClient({ endpointUrl: ENDPOINT, fetchImpl: impl, cacheStore: store })
    await client.load()
    const fallback = await client.load()
    expect(fallback.sequence).toBe(2)
  })

  it("does not mask guard failures with the cache", async () => {
    const store = new MemoryCacheStore()
    const good = fakeFetch([{ status: 200, body: doc(2) }])
    await new ConfigRegistryClient({
      endpointUrl: ENDPOINT,
      fetchImpl: good.impl,
      cacheStore: store,
    }).load()

    const bad = fakeFetch([{ status: 200, body: { ...doc(3), env: "prod" } }])
    const guarded = new ConfigRegistryClient({
      endpointUrl: ENDPOINT,
      fetchImpl: bad.impl,
      cacheStore: store,
      expected: { env: "staging" },
    })
    await expect(guarded.load()).rejects.toThrow(ConfigGuardError)
  })
})

describe("selection helpers", () => {
  it("requireProfile returns the pinned profile and names alternatives on miss", async () => {
    const { impl } = fakeFetch([{ status: 200, body: doc(1) }])
    const document = await new ConfigRegistryClient({ endpointUrl: ENDPOINT, fetchImpl: impl }).fetch()
    expect(requireProfile(document, "v4").l2Network).toBe("testnet")
    expect(() => requireProfile(document, "v9")).toThrow(/has: v4/)
  })

  it("requireService returns the endpoint and names alternatives on miss", async () => {
    const { impl } = fakeFetch([{ status: 200, body: doc(1) }])
    const document = await new ConfigRegistryClient({ endpointUrl: ENDPOINT, fetchImpl: impl }).fetch()
    expect(requireService(document, "fees")).toMatch(/^https:/)
    expect(() => requireService(document, "nope")).toThrow(/has: /)
  })
})
