import { createHash } from "node:crypto"
import { execFileSync } from "node:child_process"
import { lstatSync, readFileSync, readdirSync, writeFileSync } from "node:fs"
import path from "node:path"
import { fileURLToPath } from "node:url"

const hash = (bytes) => createHash("sha256").update(bytes).digest("hex")
export function artifactDigest(root) {
  const entries = []
  const visit = (relative) => {
    const file = path.join(root, relative)
    const stat = lstatSync(file)
    if (stat.isSymbolicLink()) throw new Error("Contract artifacts must not contain symlinks")
    if (stat.isDirectory()) {
      for (const name of readdirSync(file).sort()) visit(path.join(relative, name))
    } else if (stat.isFile()) entries.push([relative, hash(readFileSync(file))])
    else throw new Error("Unsupported contract artifact input")
  }
  visit("")
  if (!entries.length) throw new Error("Contract artifacts are missing")
  return hash(JSON.stringify(entries))
}

export function imageEvidence({
  repository,
  revision,
  runId,
  runAttempt,
  imageRepository,
  digest,
  inputs,
}) {
  if (
    !/^[\w.-]+\/[\w.-]+$/.test(repository) ||
    !/^[a-f0-9]{40}$/.test(revision) ||
    !/^[1-9][0-9]*$/.test(runId) ||
    !/^[1-9][0-9]*$/.test(runAttempt) ||
    !/^482881544723\.dkr\.ecr\.eu-west-2\.amazonaws\.com\/[\w./-]+$/.test(imageRepository) ||
    !/^sha256:[a-f0-9]{64}$/.test(digest) ||
    !/^[a-f0-9]{40}$/.test(inputs.oxideRevision) ||
    ![inputs.lockfileSha256, inputs.dockerfileSha256, inputs.artifactsSha256].every((v) =>
      /^[a-f0-9]{64}$/.test(v),
    )
  )
    throw new Error("Invalid backend image producer evidence")
  return {
    schema: 1,
    repository,
    revision,
    workflow: ".github/workflows/deploy-backend.yml",
    runId: Number(runId),
    runAttempt: Number(runAttempt),
    image: `${imageRepository}@${digest}`,
    tag: `account-service-${revision}-${runId}-${runAttempt}`,
    inputs,
  }
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const [metadataFile, imageRepository, output] = process.argv.slice(2)
  const git = (...args) => execFileSync("git", args, { encoding: "utf8" }).trim()
  if (git("rev-parse", "HEAD") !== process.env.DESIRED_REVISION)
    throw new Error("Source revision changed")
  const oxideRevision = git("-C", "vendor/oxide", "rev-parse", "HEAD")
  if (!git("ls-tree", "HEAD", "vendor/oxide").includes(`commit ${oxideRevision}\t`)) {
    throw new Error("Oxide checkout does not match the source commit")
  }
  const evidence = imageEvidence({
    repository: process.env.GITHUB_REPOSITORY,
    revision: process.env.DESIRED_REVISION,
    runId: process.env.GITHUB_RUN_ID,
    runAttempt: process.env.GITHUB_RUN_ATTEMPT,
    imageRepository,
    digest: JSON.parse(readFileSync(metadataFile, "utf8"))["containerimage.digest"],
    inputs: {
      oxideRevision,
      lockfileSha256: hash(readFileSync("pnpm-lock.yaml")),
      dockerfileSha256: hash(readFileSync("packages/backend/Dockerfile.service")),
      artifactsSha256: artifactDigest("packages/contracts/src/artifacts"),
    },
  })
  writeFileSync(output, JSON.stringify(evidence) + "\n", { flag: "wx" })
}
