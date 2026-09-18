import { execFileSync } from "node:child_process"
import { appendFileSync } from "node:fs"
import { fileURLToPath } from "node:url"
import { lockKey, requestId } from "./canonical-release.mjs"
import { canonicalObjects, canonicalStore } from "./canonical-store.mjs"
import { canonicalTarget } from "./canonical-target.mjs"

const pushTarget = "canonical-staging"

export function assertMergeProvenance(event, ref) {
  if (event !== "push" || ref !== "refs/heads/next")
    throw new Error(
      "Only a merge to next composes a request; a dispatch must supply a reviewed one",
    )
}

export async function acceptedRequest(walletBucket, get) {
  const lock = await get(walletBucket, lockKey)
  if (!lock)
    throw new Error("No canonical release owns the wallet; publish one reviewed release first")
  const completion = JSON.parse(lock.bytes)
  if (completion.state !== "complete")
    throw new Error(
      "The last canonical release is unfinished; complete it before a merge publishes",
    )
  const saved = await get(walletBucket, `releases/requests/${completion.requestId}.request.json`)
  if (!saved)
    throw new Error(
      "The last canonical release saved no request; publish one reviewed release first",
    )
  const accepted = JSON.parse(saved.bytes)
  if (requestId(accepted) !== completion.requestId)
    throw new Error("The saved canonical request does not match the completed release")
  return accepted
}

export function assertSameRelease(before, accepted) {
  if (before.completion?.requestId !== requestId(accepted))
    throw new Error("Another canonical release completed while the merge planned")
}

export function pushRequest(accepted, revision, walletBucket) {
  if (accepted.target !== pushTarget)
    throw new Error(`A merge publishes ${pushTarget} only, not ${accepted.target}`)
  if (accepted.storage?.walletBucket !== walletBucket)
    throw new Error("The saved canonical request names another wallet bucket")
  if (!/^[a-f0-9]{40}$/.test(revision)) throw new Error("A merge needs the pushed commit")
  const { before, supersedes, ...approved } = accepted
  return { ...approved, revision }
}

async function main() {
  assertMergeProvenance(process.env.GITHUB_EVENT_NAME, process.env.GITHUB_REF)
  const target = canonicalTarget(pushTarget)
  const region = "eu-west-2"
  const walletBucket = execFileSync(
    ".github/scripts/read-ssm-facts.sh",
    [target.tier, "web-wallet/bucket"],
    { encoding: "utf8" },
  ).trim()
  const { get } = canonicalObjects(region, target.accountId)
  const accepted = await acceptedRequest(walletBucket, get)
  const request = pushRequest(accepted, process.env.GITHUB_SHA, walletBucket)
  request.before = await canonicalStore(request).observe()
  assertSameRelease(request.before, accepted)
  appendFileSync(
    process.env.GITHUB_ENV,
    `DESIRED_REQUEST=${JSON.stringify(request)}\nDESIRED_REQUEST_ID=${requestId(request)}\n`,
  )
}

if (process.argv[1] === fileURLToPath(import.meta.url)) await main()
