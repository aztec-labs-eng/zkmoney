/**
 * The registry record is a deploy's only durable memory, shared by every network. A bad merge
 * either drops a live network's address/fingerprint (silently redeploying an FPC that user notes
 * are held against) or reports a stale record as current (skipping a deploy that was needed).
 */
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { afterEach, beforeEach, describe, expect, it } from "vitest"
import { Network } from "@obsidion/core/constants"
import {
  getSavedArtifactHash,
  getSavedConfigHash,
  retireClaimFpcGeneration,
  saveDeploymentProgress,
  savedMetadataMatches,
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
  it("reads nothing from a registry that does not exist yet", () => {
    expect(getSavedConfigHash(NAME, opts(Network.SANDBOX))).toBeUndefined()
    expect(getSavedArtifactHash(NAME, opts(Network.SANDBOX))).toBeUndefined()
    expect(savedMetadataMatches(NAME, opts(Network.SANDBOX), { policyManifest: MANIFEST_A })).toBe(
      false,
    )
  })

  it("honors a legacy flat configHash for the active network", () => {
    seed({ address: { sandbox: ADDR(1) }, artifactHash: "a0", configHash: "flat" })
    expect(getSavedConfigHash(NAME, opts(Network.SANDBOX))).toBe("flat")
  })

  it("reads the active network's slot from a network-scoped configHash", () => {
    seed({
      address: { sandbox: ADDR(1), testnet: ADDR(2) },
      artifactHash: "a0",
      configHash: { sandbox: "s", testnet: "t" },
    })
    expect(getSavedConfigHash(NAME, opts(Network.SANDBOX))).toBe("s")
    expect(getSavedConfigHash(NAME, opts(Network.TESTNET))).toBe("t")
    expect(getSavedConfigHash(NAME, opts(Network.MAINNET))).toBeUndefined()
  })

  it("reads the active network's stamp, ignoring a leftover flat hash", () => {
    seed({
      address: { sandbox: ADDR(1) },
      artifactHash: "flat",
      artifactHashByNetwork: { sandbox: "scoped" },
    })
    expect(getSavedArtifactHash(NAME, opts(Network.SANDBOX))).toBe("scoped")
  })

  it("ignores a legacy flat artifactHash — it may be another network's deployment", () => {
    seed({ address: { sandbox: ADDR(1) }, artifactHash: "legacy" })
    expect(getSavedArtifactHash(NAME, opts(Network.SANDBOX))).toBeUndefined()
  })

  it("ignores another network's scoped stamp", () => {
    seed({
      address: { sandbox: ADDR(1) },
      artifactHashByNetwork: { testnet: "testnet-only" },
    })
    expect(getSavedArtifactHash(NAME, opts(Network.SANDBOX))).toBeUndefined()
  })

  it("keeps the other network's address, configHash and artifactHash when a second network deploys", () => {
    saveDeploymentProgress(NAME, ADDR(1), "a-sandbox", opts(Network.SANDBOX), "s")
    saveDeploymentProgress(NAME, ADDR(2), "a-testnet", opts(Network.TESTNET), "t")

    expect(getSavedConfigHash(NAME, opts(Network.SANDBOX))).toBe("s")
    expect(getSavedConfigHash(NAME, opts(Network.TESTNET))).toBe("t")
    expect(getSavedArtifactHash(NAME, opts(Network.SANDBOX))).toBe("a-sandbox")
    expect(getSavedArtifactHash(NAME, opts(Network.TESTNET))).toBe("a-testnet")
    expect(read().address).toMatchObject({ sandbox: ADDR(1), testnet: ADDR(2) })
    expect(read().artifactHashByNetwork).toEqual({ sandbox: "a-sandbox", testnet: "a-testnet" })
    // No flat companion: it would name testnet here while sandbox is equally current.
    expect(read().artifactHash).toBeUndefined()
  })

  it("leaves the recorded hash alone when a save carries no artifact hash", () => {
    saveDeploymentProgress(NAME, ADDR(1), "a-sandbox", opts(Network.SANDBOX))
    saveDeploymentProgress(NAME, ADDR(1), undefined, opts(Network.SANDBOX))

    expect(read().artifactHashByNetwork).toEqual({ sandbox: "a-sandbox" })
  })

  it("replaces a legacy flat policy manifest with a network-scoped one", () => {
    seed({ address: { sandbox: ADDR(1) }, artifactHash: "a1", policyManifest: MANIFEST_A })
    const metadata = { policyManifest: MANIFEST_A }
    // A flat manifest can't be attributed to a network, so it must not read as current.
    expect(savedMetadataMatches(NAME, opts(Network.SANDBOX), metadata)).toBe(false)

    saveDeploymentProgress(NAME, ADDR(1), "a1", opts(Network.SANDBOX), undefined, metadata)
    expect(savedMetadataMatches(NAME, opts(Network.SANDBOX), metadata)).toBe(true)
    // The flat keys are replaced, not merged alongside the network key — a merge still satisfies
    // savedMetadataMatches, so only the written shape pins this.
    expect(Object.keys(read().policyManifest)).toEqual([Network.SANDBOX])
  })

  it("keeps the other network's policy manifest when a second network deploys", () => {
    saveDeploymentProgress(NAME, ADDR(1), "a1", opts(Network.SANDBOX), undefined, {
      policyManifest: MANIFEST_A,
    })
    saveDeploymentProgress(NAME, ADDR(2), "a2", opts(Network.TESTNET), undefined, {
      policyManifest: MANIFEST_B,
    })
    expect(savedMetadataMatches(NAME, opts(Network.SANDBOX), { policyManifest: MANIFEST_A })).toBe(
      true,
    )
    expect(savedMetadataMatches(NAME, opts(Network.TESTNET), { policyManifest: MANIFEST_B })).toBe(
      true,
    )
  })

  it("reports a mismatch when the manifest moved or belongs to another network", () => {
    saveDeploymentProgress(NAME, ADDR(1), "a1", opts(Network.SANDBOX), undefined, {
      policyManifest: MANIFEST_A,
    })
    expect(savedMetadataMatches(NAME, opts(Network.SANDBOX), { policyManifest: MANIFEST_B })).toBe(
      false,
    )
    expect(savedMetadataMatches(NAME, opts(Network.TESTNET), { policyManifest: MANIFEST_A })).toBe(
      false,
    )
  })
})
