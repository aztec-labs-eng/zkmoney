import assert from "node:assert/strict"
import { mkdtempSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import path from "node:path"
import { test } from "node:test"
import { artifactDigest, imageEvidence } from "./backend-image-evidence.mjs"

const input = {
  repository: "aztec-labs-eng/obsidion-wallet",
  revision: "a".repeat(40),
  runId: "1234",
  runAttempt: "2",
  imageRepository: "482881544723.dkr.ecr.eu-west-2.amazonaws.com/backend",
  digest: "sha256:" + "b".repeat(64),
  inputs: {
    oxideRevision: "c".repeat(40),
    artifactsSha256: "d".repeat(64),
    dockerfileSha256: "e".repeat(64),
    lockfileSha256: "f".repeat(64),
  },
}
test("producer evidence binds the image to a source and workflow attempt", () => {
  const evidence = imageEvidence(input)
  assert.equal(evidence.image, `${input.imageRepository}@${input.digest}`)
  assert.equal(evidence.tag, `account-service-${input.revision}-1234-2`)
  assert.equal(evidence.runAttempt, 2)
  assert.deepEqual(evidence.inputs, input.inputs)
})
for (const changed of [
  { revision: "next" },
  { runId: "" },
  { runAttempt: "0" },
  { digest: "unknown" },
  { imageRepository: "999999999999.dkr.ecr.eu-west-2.amazonaws.com/backend" },
  { inputs: { ...input.inputs, artifactsSha256: "" } },
]) {
  test(`rejects incomplete producer identity ${JSON.stringify(changed)}`, () => {
    assert.throws(() => imageEvidence({ ...input, ...changed }), /Invalid/)
  })
}
test("artifact evidence changes when generated contract bytes change", () => {
  const root = mkdtempSync(path.join(tmpdir(), "image-artifacts-"))
  try {
    writeFileSync(path.join(root, "contract.json"), "first compilation")
    const before = artifactDigest(root)
    assert.equal(artifactDigest(root), before)
    writeFileSync(path.join(root, "contract.json"), "second compilation")
    assert.notEqual(artifactDigest(root), before)
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})
