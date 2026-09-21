import { createHash } from "node:crypto"
import { describe, expect, it } from "vitest"
import { prepareArtifactRelease } from "../src/prepareArtifactRelease.ts"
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
    previousProfile,
    previousManifestBody,
    compiledArtifacts,
    classIdForArtifact,
  }
}

describe("prepareArtifactRelease", () => {
  it("carries history, adds current compiled classes and pins the exact generated manifest", async () => {
    const input = fixture()
    const result = await prepareArtifactRelease(
      { ...input, generation: "v5" },
      input.classIdForArtifact,
    )

    expect(Object.keys(result.manifest.classes)).toEqual([
      OLD_CLASS,
      NEW_CLASS,
      HISTORIC_SUCCESSOR_CLASS,
    ])
    expect(result.manifest.versionId).toBe("0.2.0")
    expect(result.manifest.classes[OLD_CLASS].artifact.sha256).toBe(
      JSON.parse(input.previousManifestBody).classes[OLD_CLASS].artifact.sha256,
    )
    expect(result.manifest.classes[NEW_CLASS].artifact.url).toBe(
      `https://cdn.staging.zk.money/artifacts/v5/${
        result.blobs.find((blob) => blob.sourcePath === "NewWalletContract.json")!.sha256
      }.json`,
    )
    expect(result.blobs.map((blob) => blob.sourcePath)).toEqual([
      "NewWalletContract.json",
      "PaylinkDirect.json",
    ])
    expect(result.profile.versions["0.2.0"].artifactManifestSha256).toBe(
      digest(result.manifestBody),
    )
  })

  it("refuses to lose a class required by the new profile", async () => {
    const input = fixture()
    input.compiledArtifacts = []
    await expect(
      prepareArtifactRelease({ ...input, generation: "v5" }, input.classIdForArtifact),
    ).rejects.toThrow(NEW_CLASS)
  })

  it("refuses history whose bytes do not match the previous profile pin", async () => {
    const input = fixture()
    input.previousManifestBody += " "
    await expect(
      prepareArtifactRelease({ ...input, generation: "v5" }, input.classIdForArtifact),
    ).rejects.toThrow(/pins artifact manifest/)
  })
})
