// @vitest-environment node
/** The node the migration reads the retired v5 rollup through, and the key it sends there. */
import { describe, expect, it, vi } from "vitest"
import type { EndpointOverrides } from "../../src/config/endpointOverrides"
import { resolveBootConfig } from "../../src/config/env"
import { PORTAL, sandboxProfile } from "../fixtures/sandboxProfile"

const ENV = {
  VITE_CONFIG_PROFILE_URL: "http://localhost:8083/profiles/sandbox.json",
  VITE_CONFIG_EXPECTED_PROFILE_ID: "sandbox",
  VITE_NODE_API_KEY: "active-key",
}
const ARCHIVE_ENV = {
  ...ENV,
  VITE_V5_ARCHIVE_NODE_URL: "https://archive.example",
  VITE_V5_ARCHIVE_NODE_API_KEY: "archive-key",
}
const SNAPSHOT = "https://snapshot.example"
const DEFAULT = { source: "default", isDefault: true }
const CUSTOM = { source: "settings", isDefault: false }

/** The live version plus a retired one on another node: the rollup a cutover left. */
function withRetiredRollup() {
  const profile = sandboxProfile()
  profile.versions["0.0.2"] = { ...profile.versions["0.0.1"] }
  profile.versions["0.0.1"].nodeUrl = "http://retired-node.test"
  profile.current = "0.0.2"
  return profile
}

const featuresDocument = (features: Record<string, unknown>) => ({
  schemaVersion: "1",
  profileId: "sandbox",
  network: "sandbox",
  features,
})

type FeaturesAnswer = { document: unknown } | "missing" | "offline"

function serve(features: FeaturesAnswer) {
  return vi.fn(async (input: RequestInfo | URL) => {
    if (!String(input).includes("/features/"))
      return { ok: true, status: 200, json: async () => withRetiredRollup() }
    if (features === "offline") throw new TypeError("network down")
    if (features === "missing") return { ok: false, status: 404, json: async () => ({}) }
    return { ok: true, status: 200, json: async () => features.document }
  }) as unknown as typeof fetch
}

async function boot(
  env: Record<string, string>,
  features: FeaturesAnswer,
  overrides: EndpointOverrides = {},
) {
  const { config } = await resolveBootConfig({
    env,
    fetchImpl: serve(features),
    readEndpointOverrides: () => overrides,
  })
  return config
}

const sourceNodeOf = (config: Awaited<ReturnType<typeof boot>>) => {
  const nodes = config.sourceRollups?.map((rollup) => rollup.nodeUrl)
  expect(config.sourceRollupNodes?.get(PORTAL.toLowerCase())).toBe(nodes?.[0])
  return nodes
}

describe("the v5 source node", () => {
  it.each<[string, FeaturesAnswer]>([
    ["no features document", "missing"],
    ["an unreachable features document", "offline"],
    ["a document without the feature", { document: featuresDocument({}) }],
    [
      "a rejected feature",
      { document: featuresDocument({ v5Snapshot: { nodeUrl: "not a url" } }) },
    ],
  ])("is the build's archive node, with its key, given %s", async (_, features) => {
    const config = await boot(ARCHIVE_ENV, features)
    expect(sourceNodeOf(config)).toEqual(["https://archive.example"])
    expect(config.sourceRollupApiKey).toBe("archive-key")
    expect(config.nodeApiKey).toBe("active-key")
  })

  it("is the v5Snapshot feature's node, as the default and with no key", async () => {
    const config = await boot(ARCHIVE_ENV, {
      document: featuresDocument({ v5Snapshot: { nodeUrl: SNAPSHOT } }),
    })
    expect(sourceNodeOf(config)).toEqual([SNAPSHOT])
    expect(config.endpoints.sourceNode).toEqual(DEFAULT)
    expect(config.sourceRollupApiKey).toBeUndefined()
    expect(config.nodeApiKey).toBe("active-key")
  })

  it("is the node saved in Settings over the feature", async () => {
    const saved = "https://user-node.example"
    const config = await boot(
      ARCHIVE_ENV,
      { document: featuresDocument({ v5Snapshot: { nodeUrl: SNAPSHOT } }) },
      { sourceNode: saved },
    )
    expect(sourceNodeOf(config)).toEqual([saved])
    expect(config.endpoints.sourceNode).toEqual(CUSTOM)
    expect(config.sourceRollupApiKey).toBeUndefined()
  })

  it("is the retired rollup's own node when neither the build nor the features name one", async () => {
    const config = await boot(ENV, "missing")
    expect(sourceNodeOf(config)).toEqual(["http://retired-node.test"])
  })
})
