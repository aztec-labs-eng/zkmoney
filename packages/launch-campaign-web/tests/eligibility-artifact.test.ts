import { mkdtempSync, readFileSync, statSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { describe, expect, it } from "vitest"
import {
  ELIGIBILITY_ANCHORS,
  ELIGIBILITY_LISTS_ENV,
  resolveEligibilityLists,
} from "../lib/eligibility/anchor"
import { EligibilityChecker } from "../lib/eligibility/local-check"
import { parseAddressList } from "../lib/eligibility/tree"
import { FIELD_BYTES, treeArtifactPath } from "../lib/eligibility/wire"
import {
  buildConfiguredTree,
  configuredAddressLists,
  configuredAnchor,
  ELIGIBILITY_ROOT_HEX,
  ELIGIBILITY_TREE_META,
  rootHex,
  writeEligibilityArtifact,
} from "../scripts/lib/eligibility-artifact"
import { ELIGIBILITY_ROOT } from "../src/api/eligibility"

const scratch = () => mkdtempSync(join(tmpdir(), "lcw-eligibility-"))
const listNames = (env: NodeJS.ProcessEnv) =>
  configuredAddressLists(env).map(({ file }) => file.split("/").pop())

describe("the committed lists", () => {
  it("are the real ones unless the env selects the sample", () => {
    const real = ["zkmoney-addresses.txt", "aztec-token-sale-addresses.txt"]
    expect(listNames({})).toEqual(real)
    expect(listNames({ [ELIGIBILITY_LISTS_ENV]: "real" })).toEqual(real)
    expect(listNames({ [ELIGIBILITY_LISTS_ENV]: "sample" })).toEqual([
      "zkmoney-addresses.sample.txt",
      "aztec-token-sale-addresses.sample.txt",
    ])
    expect(configuredAnchor({})).toBe(ELIGIBILITY_ANCHORS.real)
    expect(() => resolveEligibilityLists("staging")).toThrow(/"real" or "sample"/)
  })

  it("hold one address per leaf of the real anchor", () => {
    // Hashing the real list takes minutes, which the build pays; the count is the cheap half of
    // the check and catches a list edited without regenerating the anchor.
    const count = configuredAddressLists({}).reduce(
      (n, { file }) => n + parseAddressList(readFileSync(file, "utf-8"), file).length,
      0,
    )
    expect(count).toBe(ELIGIBILITY_ANCHORS.real.leafCount)
    expect(ELIGIBILITY_ANCHORS.real.leafCount).toBeGreaterThan(ELIGIBILITY_ANCHORS.sample.leafCount)
  })

  it("are the sample ones under vitest, on both sides of the API", () => {
    expect(ELIGIBILITY_TREE_META).toBe(ELIGIBILITY_ANCHORS.sample)
    const tree = buildConfiguredTree()
    expect(tree.root).toBe(ELIGIBILITY_TREE_META.root)
    expect(tree.leafCount).toBe(ELIGIBILITY_TREE_META.leafCount)
    expect(ELIGIBILITY_ROOT_HEX).toBe(ELIGIBILITY_ROOT)
  })
})

describe("the generated eligibility artifact", () => {
  it("names the artifact by the one root the build, the client and the API share", () => {
    // The front end and the API deploy separately. The client derives its download path from this
    // same anchor, so a build can only ask for the file it shipped.
    const publicDir = scratch()
    const { file } = writeEligibilityArtifact(publicDir)
    expect(file).toBe(join(publicDir, treeArtifactPath(ELIGIBILITY_ROOT_HEX)))
  })

  it("writes the packed leaves where the client asks for them, named by the published root", () => {
    const publicDir = scratch()
    const { file, leafCount, bytes } = writeEligibilityArtifact(publicDir)

    expect(file).toBe(join(publicDir, treeArtifactPath(ELIGIBILITY_ROOT)))
    expect(rootHex(ELIGIBILITY_TREE_META.root)).toBe(ELIGIBILITY_ROOT)
    expect(bytes).toBe(leafCount * FIELD_BYTES)

    // The bytes on disk are what the client trusts: they must rebuild the published root.
    const leaves = new Uint8Array(readFileSync(file))
    expect(leaves.byteLength).toBe(bytes)
    const checker = new EligibilityChecker({ root: ELIGIBILITY_ROOT, leaves })
    expect(checker.root).toBe(ELIGIBILITY_ROOT)
  })

  it("leaves an artifact written from these same inputs alone", () => {
    const publicDir = scratch()
    const first = writeEligibilityArtifact(publicDir)
    expect(first.cached).toBe(false)
    const writtenAt = statSync(first.file).mtimeMs

    const second = writeEligibilityArtifact(publicDir)
    expect(second.cached).toBe(true)
    expect(second.file).toBe(first.file)
    expect(second.bytes).toBe(first.bytes)
    expect(second.leafCount).toBe(first.leafCount)
    // Untouched, so a list that has not changed costs no Poseidon at all.
    expect(statSync(second.file).mtimeMs).toBe(writtenAt)
  })

  it("rebuilds when what is on disk is not what the inputs describe", () => {
    const publicDir = scratch()
    const { file, bytes } = writeEligibilityArtifact(publicDir)
    writeFileSync(file, new Uint8Array(FIELD_BYTES))

    const again = writeEligibilityArtifact(publicDir)
    expect(again.cached).toBe(false)
    expect(again.bytes).toBe(bytes)
    expect(readFileSync(again.file).byteLength).toBe(bytes)
  })

  it("fails the build when the configured list is not the one the selected root was cut from", () => {
    const publicDir = scratch()
    const list = join(publicDir, "other.txt")
    writeFileSync(list, "0x000000000000000000000000000000000000dead\n")
    expect(() =>
      writeEligibilityArtifact(publicDir, { ...process.env, ELIGIBILITY_ZKMONEY_ADDRESSES: list }),
    ).toThrow(/eligibility root mismatch.*other\.txt.*committed sample tree/s)
  })
})
