// Puts the bundle of this checkout in dist/: the pinned wallet commit, this checkout's protocol and
// the hash of this checkout's bundle inputs (`assetName` in check.mjs). It keeps dist/ when dist/
// already holds that bundle, else it downloads it from the source-generations release through the
// GitHub REST API. With `--run <commit>`, it downloads it instead from the generation-v5 artifact
// of that commit's last successful ci-generation-v5 run: the bundle of a pull request, which only a
// push to main publishes. Exits 2 only when the release, the run or its asset is absent. Any other
// failure (no token, auth, network) exits 1.
//
// Env: GH_TOKEN or GITHUB_TOKEN. GH_REPO or GITHUB_REPOSITORY names the repository, else the
// origin remote of the checkout does.
import { execFileSync } from "node:child_process"
import {
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs"
import { tmpdir } from "node:os"
import path from "node:path"
import { assetName, dist, inputsHash, protocol, readBundle } from "./check.mjs"

const [flag, runCommit] = process.argv.slice(2)
if (flag !== undefined && (flag !== "--run" || !runCommit))
  throw new Error("Usage: fetch.mjs [--run <commit>]")

const RELEASE = "source-generations"
const API = "https://api.github.com"
const pin = JSON.parse(
  readFileSync(new URL("../source.json", import.meta.url), "utf8"),
).walletCommit

const holds = (bundle) =>
  bundle?.walletCommit === pin && bundle.protocol === protocol && bundle.inputs === inputsHash

const held = () => {
  try {
    return holds(readBundle())
  } catch {
    return false
  }
}

if (held()) {
  console.error(`dist/ already holds ${assetName}`)
  process.exit(0)
}

const absent = (message) => {
  console.error(message)
  process.exit(2)
}

const token = process.env.GH_TOKEN || process.env.GITHUB_TOKEN
if (!token) throw new Error("Set GH_TOKEN or GITHUB_TOKEN to read the source-generations release")

const repo = (() => {
  const named = process.env.GH_REPO || process.env.GITHUB_REPOSITORY
  if (named) return named
  const remote = execFileSync("git", ["remote", "get-url", "origin"], { encoding: "utf8" }).trim()
  const match = /github\.com[:/]([^/]+\/[^/]+?)(?:\.git)?$/.exec(remote)
  if (!match) throw new Error(`Set GH_REPO: the origin remote ${remote} is not a GitHub repository`)
  return match[1]
})()

const request = async (url, accept = "application/vnd.github+json") => {
  const response = await fetch(url, {
    headers: {
      "Accept": accept,
      "Authorization": `Bearer ${token}`,
      "X-GitHub-Api-Version": "2022-11-28",
    },
  })
  if (response.status !== 404 && !response.ok)
    throw new Error(`GET ${url}: ${response.status} ${await response.text()}`)
  return response
}

const asset = assetName

/** The bundle's .tar.zst from the source-generations release. */
async function releaseAsset() {
  const release = await request(`${API}/repos/${repo}/releases/tags/${RELEASE}`)
  if (release.status === 404) {
    // A token without access to the repository also gets 404, which is not an absent release.
    if ((await request(`${API}/repos/${repo}`)).status === 404)
      throw new Error(`${repo} is not readable with the given token`)
    absent(`${repo} has no ${RELEASE} release`)
  }
  const { id } = await release.json()

  let found
  for (let page = 1; !found; page++) {
    const response = await request(
      `${API}/repos/${repo}/releases/${id}/assets?per_page=100&page=${page}`,
    )
    if (response.status === 404)
      throw new Error(`The ${RELEASE} release vanished while it was read`)
    const assets = await response.json()
    if (assets.length === 0) absent(`The ${RELEASE} release has no ${asset}`)
    found = assets.find((entry) => entry.name === asset)
  }

  const download = await request(found.url, "application/octet-stream")
  if (download.status === 404) throw new Error(`${asset} vanished while it was downloaded`)
  return Buffer.from(await download.arrayBuffer())
}

/** The zip of the generation-v5 artifact of `commit`'s last successful ci-generation-v5 run. */
async function runArtifact(commit) {
  const runs = await request(
    `${API}/repos/${repo}/actions/workflows/ci-generation-v5.yml/runs?head_sha=${commit}&status=success&per_page=1`,
  )
  const [run] = runs.status === 404 ? [] : (await runs.json()).workflow_runs
  if (!run) absent(`No ci-generation-v5 run of ${commit} has succeeded`)
  const artifacts = await request(
    `${API}/repos/${repo}/actions/runs/${run.id}/artifacts?name=generation-v5`,
  )
  const artifact =
    artifacts.status === 404
      ? undefined
      : (await artifacts.json()).artifacts.find((a) => !a.expired)
  if (!artifact)
    absent(`ci-generation-v5 run ${run.id} of ${commit} kept no generation-v5 artifact`)
  const download = await request(artifact.archive_download_url)
  if (download.status === 404)
    throw new Error(`The artifact of run ${run.id} vanished while it was downloaded`)
  return Buffer.from(await download.arrayBuffer())
}

const download = runCommit ? await runArtifact(runCommit) : await releaseAsset()

const work = mkdtempSync(path.join(tmpdir(), "generation-v5-"))
try {
  if (runCommit) {
    writeFileSync(path.join(work, "artifact.zip"), download)
    execFileSync("unzip", ["-q", path.join(work, "artifact.zip"), "-d", work])
    if (!existsSync(path.join(work, asset)))
      throw new Error(`The ci-generation-v5 run of ${runCommit} did not build ${asset}`)
  } else writeFileSync(path.join(work, asset), download)
  const unpacked = path.join(work, "dist")
  mkdirSync(unpacked)
  execFileSync("tar", ["--zstd", "-xf", path.join(work, asset), "-C", unpacked])
  if (!holds(readBundle(unpacked)))
    throw new Error(
      `${asset} does not hold the bundle of wallet commit ${pin}, protocol ${protocol} and inputs ${inputsHash}`,
    )
  rmSync(dist, { recursive: true, force: true })
  cpSync(unpacked, dist, { recursive: true })
  console.error(
    runCommit
      ? `Fetched ${asset} from the ci-generation-v5 run of ${runCommit}`
      : `Fetched ${asset}`,
  )
} finally {
  rmSync(work, { recursive: true, force: true })
}
