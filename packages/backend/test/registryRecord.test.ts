/**
 * The registry record is the address ledger every network shares. A bad merge drops a live
 * network's address or fingerprint — silently pointing clients at a dead instance.
 */
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { afterEach, beforeEach, describe, expect, it } from "vitest"
import { Network } from "@obsidion/core/constants"
import { retireClaimFpcGeneration, saveDeploymentProgress } from "../src/registryRecord.js"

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


describe("retireClaimFpcGeneration", () => {
  it("moves the current record into retired[network], deduped by address", () => {
    seed({ address: { sandbox: ADDR(1) }, policyManifest: { sandbox: MANIFEST_A } })
    retireClaimFpcGeneration(NAME, opts(Network.SANDBOX))
    retireClaimFpcGeneration(NAME, opts(Network.SANDBOX))
    expect(read().retired.sandbox).toEqual([{ address: ADDR(1), policyManifest: MANIFEST_A }])
  })

  it("replaces a same-address entry whose manifest differs (fresh chain reuses the canonical address)", () => {
    seed({
      address: { sandbox: ADDR(1) },
      policyManifest: { sandbox: MANIFEST_B },
      retired: { sandbox: [{ address: ADDR(1), policyManifest: MANIFEST_A }] },
    })
    retireClaimFpcGeneration(NAME, opts(Network.SANDBOX))
    expect(read().retired.sandbox).toEqual([{ address: ADDR(1), policyManifest: MANIFEST_B }])
  })

  it("leaves other networks' retired lists alone", () => {
    seed({
      address: { sandbox: ADDR(1), testnet: ADDR(2) },
      policyManifest: { sandbox: MANIFEST_A, testnet: MANIFEST_B },
      retired: { testnet: [{ address: ADDR(3), policyManifest: MANIFEST_B }] },
    })
    retireClaimFpcGeneration(NAME, opts(Network.SANDBOX))
    expect(read().retired.sandbox).toEqual([{ address: ADDR(1), policyManifest: MANIFEST_A }])
    expect(read().retired.testnet).toEqual([{ address: ADDR(3), policyManifest: MANIFEST_B }])
  })

  it("is a no-op without an address or manifest for the network", () => {
    seed({ address: { testnet: ADDR(2) }, policyManifest: { testnet: MANIFEST_B } })
    retireClaimFpcGeneration(NAME, opts(Network.SANDBOX))
    expect(read().retired).toBeUndefined()
  })
})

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
