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
  getSavedClassId,
  saveClassOnlyProgress,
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

  it("prefers the active network's artifactHash over the flat one", () => {
    seed({
      address: { sandbox: ADDR(1) },
      artifactHash: "flat",
      artifactHashByNetwork: { sandbox: "scoped" },
    })
    expect(getSavedArtifactHash(NAME, opts(Network.SANDBOX))).toBe("scoped")
  })

  it("falls back to a legacy flat artifactHash", () => {
    seed({ address: { sandbox: ADDR(1) }, artifactHash: "legacy" })
    expect(getSavedArtifactHash(NAME, opts(Network.SANDBOX))).toBe("legacy")
  })

  it("keeps the other network's address, configHash and artifactHash when a second network deploys", () => {
    saveDeploymentProgress(NAME, ADDR(1), { artifactHash: "a-sandbox" }, opts(Network.SANDBOX), "s")
    saveDeploymentProgress(NAME, ADDR(2), { artifactHash: "a-testnet" }, opts(Network.TESTNET), "t")

    expect(getSavedConfigHash(NAME, opts(Network.SANDBOX))).toBe("s")
    expect(getSavedConfigHash(NAME, opts(Network.TESTNET))).toBe("t")
    expect(getSavedArtifactHash(NAME, opts(Network.SANDBOX))).toBe("a-sandbox")
    expect(getSavedArtifactHash(NAME, opts(Network.TESTNET))).toBe("a-testnet")
    expect(read().address).toMatchObject({ sandbox: ADDR(1), testnet: ADDR(2) })
    // artifactHash is a single value per contract, not network-scoped, so this one stays flat.
    expect(typeof read().artifactHash).toBe("string")
  })

  it("leaves both recorded hashes alone when a save carries no artifact hash", () => {
    saveDeploymentProgress(NAME, ADDR(1), { artifactHash: "a-sandbox" }, opts(Network.SANDBOX))
    saveDeploymentProgress(NAME, ADDR(1), undefined, opts(Network.SANDBOX))

    expect(read().artifactHash).toBe("a-sandbox")
    expect(read().artifactHashByNetwork).toEqual({ sandbox: "a-sandbox" })
  })

  it("replaces a legacy flat policy manifest with a network-scoped one", () => {
    seed({ address: { sandbox: ADDR(1) }, artifactHash: "a1", policyManifest: MANIFEST_A })
    const metadata = { policyManifest: MANIFEST_A }
    // A flat manifest can't be attributed to a network, so it must not read as current.
    expect(savedMetadataMatches(NAME, opts(Network.SANDBOX), metadata)).toBe(false)

    saveDeploymentProgress(NAME, ADDR(1), { artifactHash: "a1" }, opts(Network.SANDBOX), undefined, metadata)
    expect(savedMetadataMatches(NAME, opts(Network.SANDBOX), metadata)).toBe(true)
    // The flat keys are replaced, not merged alongside the network key — a merge still satisfies
    // savedMetadataMatches, so only the written shape pins this.
    expect(Object.keys(read().policyManifest)).toEqual([Network.SANDBOX])
  })

  it("keeps the other network's policy manifest when a second network deploys", () => {
    saveDeploymentProgress(NAME, ADDR(1), { artifactHash: "a1" }, opts(Network.SANDBOX), undefined, {
      policyManifest: MANIFEST_A,
    })
    saveDeploymentProgress(NAME, ADDR(2), { artifactHash: "a2" }, opts(Network.TESTNET), undefined, {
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
    saveDeploymentProgress(NAME, ADDR(1), { artifactHash: "a1" }, opts(Network.SANDBOX), undefined, {
      policyManifest: MANIFEST_A,
    })
    expect(savedMetadataMatches(NAME, opts(Network.SANDBOX), { policyManifest: MANIFEST_B })).toBe(
      false,
    )
    expect(savedMetadataMatches(NAME, opts(Network.TESTNET), { policyManifest: MANIFEST_A })).toBe(
      false,
    )
  })


  it("records the class id per network, and never lends one network's to another", () => {
    saveDeploymentProgress(NAME, ADDR(1), { artifactHash: "a", classId: "c-sandbox" }, opts(Network.SANDBOX))
    saveDeploymentProgress(NAME, ADDR(2), { artifactHash: "a", classId: "c-testnet" }, opts(Network.TESTNET))

    expect(getSavedClassId(NAME, opts(Network.SANDBOX))).toBe("c-sandbox")
    expect(getSavedClassId(NAME, opts(Network.TESTNET))).toBe("c-testnet")
    // A record that predates class ids has none for any network — publishing another network's
    // would tell a wallet to verify against code this one never ran.
    expect(getSavedClassId(NAME, opts(Network.MAINNET))).toBeUndefined()
  })

  it("leaves a recorded class id alone when a later save carries none", () => {
    saveDeploymentProgress(NAME, ADDR(1), { artifactHash: "a", classId: "c1" }, opts(Network.SANDBOX))
    saveDeploymentProgress(NAME, ADDR(1), undefined, opts(Network.SANDBOX))
    expect(getSavedClassId(NAME, opts(Network.SANDBOX))).toBe("c1")
  })
})

describe("saveClassOnlyProgress", () => {
  const CLASS_A = ADDR(0xaa)
  const CLASS_B = ADDR(0xbb)
  const HASH = ADDR(0xcc)
  const readName = (name: string) => JSON.parse(readFileSync(registryPath, "utf8"))[VERSION][name]

  it("records a class id with no address, since a class has no instance", () => {
    saveClassOnlyProgress("paylinkDirect", CLASS_A, opts(Network.TESTNET), HASH)
    const entry = readName("paylinkDirect")
    expect(entry.classIdByNetwork).toEqual({ testnet: CLASS_A })
    expect(entry.artifactHashByNetwork).toEqual({ testnet: HASH })
    // An invented address is what a wallet would try to verify as an instance.
    expect(entry.address).toBeUndefined()
  })

  it("keeps other networks' class ids when one network is refreshed", () => {
    saveClassOnlyProgress("paylinkEmail", CLASS_A, opts(Network.TESTNET))
    saveClassOnlyProgress("paylinkEmail", CLASS_B, opts(Network.SANDBOX))
    expect(readName("paylinkEmail").classIdByNetwork).toEqual({
      testnet: CLASS_A,
      sandbox: CLASS_B,
    })
  })

  it("overwrites this network's class id when the source changes", () => {
    saveClassOnlyProgress("paylinkDirect", CLASS_A, opts(Network.TESTNET))
    saveClassOnlyProgress("paylinkDirect", CLASS_B, opts(Network.TESTNET))
    expect(readName("paylinkDirect").classIdByNetwork.testnet).toBe(CLASS_B)
  })

  it("leaves an unrelated contract's row untouched", () => {
    seed({ address: { testnet: ADDR(1) }, artifactHash: HASH })
    saveClassOnlyProgress("obsidionAccountAlpha", CLASS_A, opts(Network.TESTNET))
    expect(read().address).toEqual({ testnet: ADDR(1) })
    expect(readName("obsidionAccountAlpha").classIdByNetwork.testnet).toBe(CLASS_A)
  })

  it("records without an artifact hash when none was computed", () => {
    saveClassOnlyProgress("paylinkDirect", CLASS_A, opts(Network.TESTNET))
    const entry = readName("paylinkDirect")
    expect(entry.classIdByNetwork.testnet).toBe(CLASS_A)
    expect(entry.artifactHash).toBeUndefined()
  })
})
