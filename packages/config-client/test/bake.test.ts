/** The features bake a page's build runs: what it reads, checks and serves, and what it refuses. */
import { mkdtempSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { describe, expect, it } from "vitest"
import {
  BAKED_FEATURES_MODULE_ID,
  bakeFeatures,
  bakedFeaturesPlugin,
  renderBakedFeaturesModule,
} from "@obsidion/config-client/bake"
import type { ProfileNetwork } from "../src/index.js"

const FEATURES_ENV = { VITE_CONFIG_EXPECTED_PROFILE_ID: "mock-v1", VITE_NETWORK: "sandbox" }
const parseNetwork = (raw: string | undefined): ProfileNetwork => {
  if (raw !== "sandbox" && raw !== "testnet" && raw !== "mainnet")
    throw new Error(`unknown network ${raw}`)
  return raw
}
const document = (overrides: object = {}) => ({
  schemaVersion: "1",
  profileId: "mock-v1",
  network: "sandbox",
  features: {},
  ...overrides,
})
const committed = (body: unknown, name = "mock-v1.json") => {
  const dir = mkdtempSync(join(tmpdir(), "baked-features-"))
  writeFileSync(join(dir, name), typeof body === "string" ? body : JSON.stringify(body, null, 2))
  return dir
}

/** Evaluates the rendered module the way the bundle would, returning its default export. */
function evaluateModule(source: string): unknown {
  return new Function(source.replace(/^export default /, "return "))()
}

describe("bakeFeatures", () => {
  it("bakes the committed document byte for byte", () => {
    const baked = bakeFeatures(FEATURES_ENV, { parseNetwork, dir: committed(document()) })
    expect(baked!.payload).toBe(JSON.stringify(document(), null, 2))
    expect(baked!.stamp).toMatchObject({ profileId: "mock-v1", publishedAt: null })
  })

  it("bakes nothing for a profile with no committed document", () => {
    const dir = committed(document(), "mock-other-v1.json")
    expect(bakeFeatures(FEATURES_ENV, { parseNetwork, dir })).toBeUndefined()
  })

  it.each<[string, unknown, RegExp]>([
    [
      "is for another profile",
      document({ profileId: "mock-other-v1" }),
      /mock-v1\.json: .*mock-other-v1/,
    ],
    ["is for another network", document({ network: "testnet" }), /mock-v1\.json: .*testnet/],
    ["is not JSON", "{", /mock-v1\.json: /],
    ["fails the wallet's checks", document({ schemaVersion: "2" }), /mock-v1\.json: .*schema/],
  ])("fails the build on a committed document that %s", (_, body, message) => {
    expect(() => bakeFeatures(FEATURES_ENV, { parseNetwork, dir: committed(body) })).toThrow(
      message,
    )
  })

  it("checks the document against the network the front reads", () => {
    const env = { ...FEATURES_ENV, VITE_NETWORK: "staging" }
    const dir = committed(document({ network: "testnet" }))
    const testnetForStaging = (raw: string | undefined) =>
      raw === "staging" ? "testnet" : parseNetwork(raw)
    expect(bakeFeatures(env, { parseNetwork: testnetForStaging, dir })?.stamp.profileId).toBe(
      "mock-v1",
    )
  })

  it("fails the build on a network the front refuses", () => {
    const env = { ...FEATURES_ENV, VITE_NETWORK: "bogus" }
    expect(() => bakeFeatures(env, { parseNetwork, dir: committed(document()) })).toThrow(
      /unknown network bogus/,
    )
  })
})

describe("renderBakedFeaturesModule", () => {
  it("keeps an own __proto__ key a key", () => {
    const value = evaluateModule(renderBakedFeaturesModule('{"__proto__":{"polluted":true}}'))
    expect(Object.hasOwn(value as object, "__proto__")).toBe(true)
    expect(Object.getPrototypeOf(value)).toBe(Object.prototype)
  })
})

describe("bakedFeaturesPlugin", () => {
  function drive(command: "build" | "serve", dir: string) {
    const plugin = bakedFeaturesPlugin({ parseNetwork, dir })
    plugin.configResolved({ env: FEATURES_ENV, command })
    plugin.buildStart()
    return evaluateModule(plugin.load(plugin.resolveId(BAKED_FEATURES_MODULE_ID)!)!)
  }

  it("serves the committed document to a build", () => {
    expect(drive("build", committed(document()))).toEqual(document())
  })

  it("bakes nothing under vite dev, and the module still resolves", () => {
    expect(drive("serve", committed(document()))).toBeUndefined()
  })

  it("fails the build on a document the wallet would refuse", () => {
    expect(() => drive("build", committed(document({ profileId: "mock-other-v1" })))).toThrow(
      /cannot bake the features document: .*mock-v1\.json/,
    )
  })
})
