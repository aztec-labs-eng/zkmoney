/**
 * The registry record is the address ledger every network shares. A bad merge drops a live
 * network's address or fingerprint — silently pointing clients at a dead instance.
 */
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { afterEach, beforeEach, describe, expect, it } from "vitest"
import { Network } from "@obsidion/core/constants"
import {
  resolveRecordedMainnetFactory,
  saveDeploymentProgress,
  saveL1FactoryAddress,
} from "../src/registryRecord.js"

const VERSION = "9.9.9"
const NAME = "claimFpc"
const ADDR = (n: number) => "0x" + n.toString(16).padStart(64, "0")

const manifest = (root: string) => ({ version: 1, depth: 6, root, entries: [] })
const MANIFEST_A = manifest("0x0a")
const MANIFEST_B = manifest("0x0b")

let dir: string
let registryPath: string

const opts = (network: Network) => ({ network, version: VERSION, registryPath })

const seed = (entry: Record<string, unknown>) =>
  writeFileSync(registryPath, JSON.stringify({ [VERSION]: { [NAME]: entry } }))

const read = () => JSON.parse(readFileSync(registryPath, "utf8"))[VERSION][NAME]

beforeEach(() => {
  // A set bucket turns every save in this suite into a real `aws s3 cp`.
  delete process.env.REGISTRY_S3_BUCKET
  dir = mkdtempSync(join(tmpdir(), "registry-record-"))
  registryPath = join(dir, "deployed-contracts.json")
})

afterEach(() => rmSync(dir, { recursive: true, force: true }))

describe("registry record", () => {
  it("keeps the other network's address, configHash and artifactHash when a second network deploys", () => {
    saveDeploymentProgress(NAME, ADDR(1), "a-sandbox", opts(Network.SANDBOX), "s")
    saveDeploymentProgress(NAME, ADDR(2), "a-testnet", opts(Network.TESTNET), "t")

    expect(read().address).toMatchObject({ sandbox: ADDR(1), testnet: ADDR(2) })
    expect(read().configHash).toEqual({ sandbox: "s", testnet: "t" })
    expect(read().artifactHashByNetwork).toEqual({ sandbox: "a-sandbox", testnet: "a-testnet" })
    // No flat companion: it would name testnet here while sandbox is equally current.
    expect(read().artifactHash).toBeUndefined()
  })

  it("replaces a legacy flat configHash with a network-scoped one", () => {
    seed({ address: { sandbox: ADDR(1) }, artifactHash: "a0", configHash: "flat" })
    saveDeploymentProgress(NAME, ADDR(1), "a1", opts(Network.SANDBOX), "s")
    // A flat hash can't be attributed to a network, so it is replaced, not merged under a key.
    expect(read().configHash).toEqual({ sandbox: "s" })
  })

  it("leaves the recorded hash alone when a save carries no artifact hash", () => {
    saveDeploymentProgress(NAME, ADDR(1), "a-sandbox", opts(Network.SANDBOX))
    saveDeploymentProgress(NAME, ADDR(1), undefined, opts(Network.SANDBOX))

    expect(read().artifactHashByNetwork).toEqual({ sandbox: "a-sandbox" })
  })

  it("replaces a legacy flat policy manifest with a network-scoped one", () => {
    seed({ address: { sandbox: ADDR(1) }, artifactHash: "a1", policyManifest: MANIFEST_A })
    saveDeploymentProgress(NAME, ADDR(1), "a1", opts(Network.SANDBOX), undefined, {
      policyManifest: MANIFEST_A,
    })
    // The flat keys are replaced, not merged alongside the network key.
    expect(Object.keys(read().policyManifest)).toEqual([Network.SANDBOX])
    expect(read().policyManifest[Network.SANDBOX]).toEqual(MANIFEST_A)
  })

  it("keeps the other network's policy manifest when a second network deploys", () => {
    saveDeploymentProgress(NAME, ADDR(1), "a1", opts(Network.SANDBOX), undefined, {
      policyManifest: MANIFEST_A,
    })
    saveDeploymentProgress(NAME, ADDR(2), "a2", opts(Network.TESTNET), undefined, {
      policyManifest: MANIFEST_B,
    })
    expect(read().policyManifest).toEqual({
      [Network.SANDBOX]: MANIFEST_A,
      [Network.TESTNET]: MANIFEST_B,
    })
  })
})

const L1 = (n: number) => "0x" + n.toString(16).padStart(40, "0")
const FACTORY = L1(0xfac)
const ZERO_L1 = L1(0)

/** A registry carrying every surface the factory write must leave untouched. */
const fullRegistry = () => ({
  "0.0.2": { [NAME]: { address: { testnet: ADDR(7) } } },
  [VERSION]: { [NAME]: { address: { mainnet: ADDR(8) } } },
  "l1Addresses": {
    mainnet: { token: L1(1), portal: L1(2), paymaster: L1(3) },
    testnet: { token: L1(4), factory: L1(5) },
  },
  "unrelated": { keep: true },
})

const seedRaw = (registry: unknown) => writeFileSync(registryPath, JSON.stringify(registry))
const readAll = () => JSON.parse(readFileSync(registryPath, "utf8"))
const mainnetOpts = () => opts(Network.MAINNET)

describe("saveL1FactoryAddress", () => {
  it("adds only the factory, preserving siblings, other networks, version slots and unrelated keys", () => {
    seedRaw(fullRegistry())
    saveL1FactoryAddress(FACTORY, mainnetOpts())

    const expected = fullRegistry() as Record<string, any>
    expected.l1Addresses.mainnet.factory = FACTORY
    expect(readAll()).toEqual(expected)
  })

  it("creates the l1Addresses structure when the registry has none", () => {
    seedRaw({ [VERSION]: {} })
    saveL1FactoryAddress(FACTORY, mainnetOpts())
    expect(readAll().l1Addresses.mainnet).toEqual({ factory: FACTORY })
  })

  it("is a no-op on an identical value and preserves the recorded spelling on a case-variant", () => {
    seedRaw({ l1Addresses: { mainnet: { factory: FACTORY } } })
    saveL1FactoryAddress(FACTORY.toUpperCase().replace("0X", "0x"), mainnetOpts())
    expect(readAll().l1Addresses.mainnet.factory).toBe(FACTORY)
  })

  it("rejects replacing a different recorded value", () => {
    seedRaw({ l1Addresses: { mainnet: { factory: L1(0xdead) } } })
    expect(() => saveL1FactoryAddress(FACTORY, mainnetOpts())).toThrow(/refusing to replace/)
    expect(readAll().l1Addresses.mainnet.factory).toBe(L1(0xdead))
  })

  it("rejects overwriting the empty-string placeholder", () => {
    seedRaw({ l1Addresses: { mainnet: { factory: "" } } })
    expect(() => saveL1FactoryAddress(FACTORY, mainnetOpts())).toThrow(/refusing to replace/)
  })

  it.each([["not-an-address"], [ZERO_L1], [L1(1).slice(0, 10)]])(
    "refuses to record the implausible value %s",
    (value) => {
      seedRaw(fullRegistry())
      expect(() => saveL1FactoryAddress(value, mainnetOpts())).toThrow(/implausible/)
      expect(readAll()).toEqual(fullRegistry())
    },
  )
})

describe("resolveRecordedMainnetFactory", () => {
  const resolve = () => resolveRecordedMainnetFactory(registryPath, VERSION)

  it("returns the recorded factory", () => {
    const registry = fullRegistry() as Record<string, any>
    registry.l1Addresses.mainnet.factory = FACTORY
    seedRaw(registry)
    expect(resolve()).toBe(FACTORY)
  })

  it.each([
    ["no l1Addresses at all", { [VERSION]: {} }],
    ["no mainnet block", { l1Addresses: { testnet: { factory: L1(5) } } }],
    ["no factory key", { l1Addresses: { mainnet: { token: L1(1) } } }],
  ])("returns undefined when there is %s", (_label, registry) => {
    seedRaw(registry)
    expect(resolve()).toBeUndefined()
  })

  it.each([
    ["the empty-string placeholder", ""],
    ["the zero address", ZERO_L1],
    ["garbage", "not-an-address"],
  ])("throws on %s", (_label, value) => {
    seedRaw({ l1Addresses: { mainnet: { factory: value } } })
    expect(() => resolve()).toThrow(/not a usable L1 address/)
  })

  it("accepts a versioned mainnet block that agrees with the top-level factory", () => {
    seedRaw({
      [VERSION]: {
        l1Addresses: { mainnet: { factory: FACTORY.toUpperCase().replace("0X", "0x") } },
      },
      l1Addresses: { mainnet: { factory: FACTORY } },
    })
    expect(resolve()).toBe(FACTORY)
  })

  it("ignores a versioned l1Addresses block for another network", () => {
    seedRaw({
      [VERSION]: { l1Addresses: { sandbox: { token: L1(1) } } },
      l1Addresses: { mainnet: { factory: FACTORY } },
    })
    expect(resolve()).toBe(FACTORY)
  })

  it.each([
    ["omits the factory", { token: L1(1) }],
    ["contradicts the top-level factory", { factory: L1(0xdead) }],
  ])("throws when a versioned mainnet block %s", (_label, block) => {
    seedRaw({
      [VERSION]: { l1Addresses: { mainnet: block } },
      l1Addresses: { mainnet: { factory: FACTORY } },
    })
    expect(() => resolve()).toThrow(/shadows the top-level factory/)
  })

  it("throws when a versioned mainnet block exists but the top-level factory is missing", () => {
    seedRaw({ [VERSION]: { l1Addresses: { mainnet: { factory: FACTORY } } }, l1Addresses: {} })
    expect(() => resolve()).toThrow(/shadows the top-level factory/)
  })
})

describe("l1 factory record: corrupt and malformed files fail closed", () => {
  const cases: [string, () => void][] = [
    ["a missing file", () => rmSync(registryPath, { force: true })],
    ["an unparseable file", () => writeFileSync(registryPath, "{ not json")],
    ["a non-object root", () => seedRaw([1, 2])],
    ["a non-object l1Addresses", () => seedRaw({ l1Addresses: "oops" })],
    ["a non-object network block", () => seedRaw({ l1Addresses: { mainnet: null } })],
    ["a non-string factory", () => seedRaw({ l1Addresses: { mainnet: { factory: 42 } } })],
  ]

  it.each(cases)("resolver throws on %s", (_label, corrupt) => {
    corrupt()
    expect(() => resolveRecordedMainnetFactory(registryPath, VERSION)).toThrow()
  })

  it.each(cases)("writer throws on %s and writes nothing", (_label, corrupt) => {
    corrupt()
    expect(() => saveL1FactoryAddress(FACTORY, mainnetOpts())).toThrow()
  })
})
