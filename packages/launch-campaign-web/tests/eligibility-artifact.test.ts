import { mkdtempSync, readFileSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { describe, expect, it } from "vitest"
import { EligibilityChecker } from "../lib/eligibility/local-check"
import { FIELD_BYTES, treeArtifactPath } from "../lib/eligibility/wire"
import {
  buildConfiguredTree,
  configuredAddressLists,
  ELIGIBILITY_ROOT_HEX,
  ELIGIBILITY_TREE_META,
  rootHex,
  writeEligibilityArtifact,
} from "../scripts/lib/eligibility-artifact"
import { ELIGIBILITY_ROOT } from "../src/api/eligibility"

const scratch = () => mkdtempSync(join(tmpdir(), "lcw-eligibility-"))

describe("the generated eligibility artifact", () => {
  it("builds from the committed sample lists when the env names none", () => {
    expect(configuredAddressLists({}).map(({ file }) => file.split("/").pop())).toEqual([
      "zkmoney-addresses.sample.txt",
      "aztec-token-sale-addresses.sample.txt",
    ])
    const tree = buildConfiguredTree({})
    expect(tree.root).toBe(ELIGIBILITY_TREE_META.root)
    expect(tree.leafCount).toBe(ELIGIBILITY_TREE_META.leafCount)
  })

  it("names the artifact by the one root the build, the client and the API share", () => {
    // The front end and the API deploy separately. The client derives its download path from this
    // same anchor, so a build can only ask for the file it shipped.
    expect(ELIGIBILITY_ROOT_HEX).toBe(ELIGIBILITY_ROOT)
    const publicDir = scratch()
    const { file } = writeEligibilityArtifact(publicDir, {})
    expect(file).toBe(join(publicDir, treeArtifactPath(ELIGIBILITY_ROOT_HEX)))
  })

  it("writes the packed leaves where the client asks for them, named by the published root", () => {
    const publicDir = scratch()
    const { file, leafCount, bytes } = writeEligibilityArtifact(publicDir, {})

    expect(file).toBe(join(publicDir, treeArtifactPath(ELIGIBILITY_ROOT)))
    expect(rootHex(ELIGIBILITY_TREE_META.root)).toBe(ELIGIBILITY_ROOT)
    expect(bytes).toBe(leafCount * FIELD_BYTES)

    // The bytes on disk are what the client trusts: they must rebuild the published root.
    const leaves = new Uint8Array(readFileSync(file))
    expect(leaves.byteLength).toBe(bytes)
    const checker = new EligibilityChecker({ root: ELIGIBILITY_ROOT, leaves })
    expect(checker.root).toBe(ELIGIBILITY_ROOT)
  })

  it("fails the build when the configured list is not the one the committed root was cut from", () => {
    const publicDir = scratch()
    const list = join(publicDir, "other.txt")
    writeFileSync(list, "0x000000000000000000000000000000000000dead\n")
    expect(() =>
      writeEligibilityArtifact(publicDir, { ELIGIBILITY_ZKMONEY_ADDRESSES: list }),
    ).toThrow(/eligibility root mismatch.*other\.txt/s)
  })
})
