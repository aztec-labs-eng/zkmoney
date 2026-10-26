import { createHash } from "node:crypto"
import { describe, expect, it } from "vitest"
import { getContractClassFromArtifact } from "@aztec-labs/stdlib/contract"
import {
  adminAccountArtifactSource,
  prepareArtifactRelease,
} from "../src/prepareArtifactRelease.ts"
import { stagingDoc } from "./helpers.ts"

const digest = (body: string) => createHash("sha256").update(body).digest("hex")
const OLD_CLASS = `0x${"1".repeat(64)}`
const NEW_CLASS = `0x${"2".repeat(64)}`
const IRRELEVANT_CLASS = `0x${"3".repeat(64)}`
const HISTORIC_SUCCESSOR_CLASS = `0x${"4".repeat(64)}`

function fixture() {
  const previousProfile = stagingDoc()
  const previousVersion = previousProfile.current
  const previousArtifactBody = JSON.stringify({ name: "PaylinkDirect", functions: [] })
  const previousArtifactSha = digest(previousArtifactBody)
  const previousManifestBody =
    JSON.stringify(
      {
        schemaVersion: "1",
        profileId: previousProfile.profileId,
        versionId: previousVersion,
        classes: {
          [OLD_CLASS]: {
            name: "PaylinkDirect",
            artifact: {
              url: `https://cdn.staging.zk.money/artifacts/v5/${previousArtifactSha}.json`,
              sha256: previousArtifactSha,
            },
          },
        },
      },
      null,
      2,
    ) + "\n"
  previousProfile.versions[previousVersion].artifactManifestSha256 = digest(previousManifestBody)

  const profile = structuredClone(previousProfile)
  const previousEntry = profile.versions[previousVersion]
  delete profile.versions[previousVersion]
  profile.current = "0.2.0"
  profile.versions[profile.current] = {
    ...previousEntry,
    gitSha: "b".repeat(40),
    contracts: { paylinkDirect: { classId: NEW_CLASS } },
  }
  delete profile.versions[profile.current].artifactManifestSha256

  const compiled = (name: string, classId: string) => {
    const body = JSON.stringify({ name, functions: [], marker: classId })
    return { path: `${name}.json`, body, value: JSON.parse(body) }
  }
  const compiledArtifacts = [
    compiled("NewWalletContract", NEW_CLASS),
    compiled("PaylinkDirect", HISTORIC_SUCCESSOR_CLASS),
    compiled("TestOnlyContract", IRRELEVANT_CLASS),
  ]
  const classIdForArtifact = async (value: unknown) => (value as { marker: string }).marker

  return {
    profile,
    previous: { profile: previousProfile, manifestBody: previousManifestBody },
    compiledArtifacts,
    classIdForArtifact,
  }
}

describe("prepareArtifactRelease", () => {
  it("carries history, adds current compiled classes and pins the exact generated manifest", async () => {
    const input = fixture()
    const result = await prepareArtifactRelease(input, input.classIdForArtifact)

    expect(Object.keys(result.manifest.classes)).toEqual([
      OLD_CLASS,
      NEW_CLASS,
      HISTORIC_SUCCESSOR_CLASS,
    ])
    expect(result.manifest.versionId).toBe("0.2.0")
    // Checksums only, the carried entry's URL included: clients derive blob URLs from the profile URL.
    expect(result.manifest.classes[OLD_CLASS].artifact).toEqual({
      sha256: JSON.parse(input.previous.manifestBody).classes[OLD_CLASS].artifact.sha256,
    })
    expect(result.manifest.classes[NEW_CLASS].artifact).toEqual({
      sha256: result.blobs.find((blob) => blob.sourcePath === "NewWalletContract.json")!.sha256,
    })
    expect(result.blobs.map((blob) => blob.sourcePath)).toEqual([
      "NewWalletContract.json",
      "PaylinkDirect.json",
    ])
    expect(result.skipped).toEqual([
      { name: "TestOnlyContract", classId: IRRELEVANT_CLASS, sourcePath: "TestOnlyContract.json" },
    ])
    expect(result.profile.versions["0.2.0"].artifactManifestSha256).toBe(
      digest(result.manifestBody),
    )
  })

  it("starts a generation with no history from the classes the profile requires", async () => {
    const input = fixture()
    const result = await prepareArtifactRelease(
      { ...input, previous: undefined },
      input.classIdForArtifact,
    )
    expect(Object.keys(result.manifest.classes)).toEqual([NEW_CLASS])
    expect(result.skipped.map((item) => item.name)).toEqual(["PaylinkDirect", "TestOnlyContract"])
  })

  it("includes Aztec's admin account class in a new generation and carries its encoding", async () => {
    const input = fixture()
    const source = adminAccountArtifactSource()
    const classId = (await getContractClassFromArtifact(source.value as never)).id.toString()
    input.profile.versions[input.profile.current].contracts = { adminAccount: { classId } }
    const first = await prepareArtifactRelease({
      profile: input.profile,
      compiledArtifacts: [source],
    })
    expect(first.manifest.classes[classId].artifact).toEqual({
      sha256: digest(source.body),
      encoding: "aztec-contract-artifact",
    })

    const next = structuredClone(first.profile)
    next.current = "0.3.0"
    next.versions = { "0.3.0": { ...next.versions["0.2.0"], gitSha: "c".repeat(40) } }
    delete next.versions["0.3.0"].artifactManifestSha256
    const carried = await prepareArtifactRelease({
      profile: next,
      previous: { profile: first.profile, manifestBody: first.manifestBody },
      compiledArtifacts: [],
    })
    expect(carried.manifest.classes[classId].artifact.encoding).toBe("aztec-contract-artifact")
  })

  it("refuses to lose a class required by the new profile", async () => {
    const input = fixture()
    input.compiledArtifacts = []
    await expect(prepareArtifactRelease(input, input.classIdForArtifact)).rejects.toThrow(NEW_CLASS)
  })

  it("refuses history whose bytes do not match the previous profile pin", async () => {
    const input = fixture()
    input.previous.manifestBody += " "
    await expect(prepareArtifactRelease(input, input.classIdForArtifact)).rejects.toThrow(
      /pins artifact manifest/,
    )
  })
})
