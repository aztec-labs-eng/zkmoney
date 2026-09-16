import { createHash } from "node:crypto"
import { execFileSync } from "node:child_process"
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"

export const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))

export function identity(env = process.env) {
  const value = {
    repository: env.GITHUB_REPOSITORY,
    run: env.GITHUB_RUN_ID,
    attempt: env.GITHUB_RUN_ATTEMPT,
    commit: env.GITHUB_SHA,
  }
  if (
    !/^[\w.-]+\/[\w.-]+$/.test(value.repository ?? "") ||
    !/^\d+$/.test(value.run ?? "") ||
    !/^\d+$/.test(value.attempt ?? "") ||
    !/^[a-f0-9]{40}$/.test(value.commit ?? "")
  ) {
    throw new Error("A repository, run, attempt and commit from GitHub Actions are required")
  }
  return value
}

export function assertIdentity(value, expected = identity()) {
  for (const key of Object.keys(expected)) {
    if (value[key] !== expected[key]) {
      throw new Error(`Stale E2E ${key}; rerun the entire E2E group, not individual consumers`)
    }
  }
}

export function artifactName(kind, id = identity()) {
  if (!/^[a-z0-9-]+$/.test(kind)) throw new Error("Invalid artifact kind")
  return `e2e-probe-${id.run}-${id.attempt}-${kind}`
}

export function privateIPv4(address) {
  if (typeof address !== "string" || !/^\d+\.\d+\.\d+\.\d+$/.test(address)) return false
  const parts = address.split(".").map(Number)
  if (parts.some((part) => part > 255)) return false
  return (
    parts[0] === 10 ||
    (parts[0] === 172 && parts[1] >= 16 && parts[1] <= 31) ||
    (parts[0] === 192 && parts[1] === 168)
  )
}

export function publicKey(value) {
  const match = /^ssh-ed25519 ([A-Za-z0-9+/]+={0,2})(?: [^\r\n]*)?$/.exec(value.trim())
  if (!match) throw new Error("Expected one ed25519 public key without authorization options")
  const bytes = Buffer.from(match[1], "base64")
  if (
    bytes.length !== 51 ||
    bytes.readUInt32BE(0) !== 11 ||
    bytes.subarray(4, 15).toString() !== "ssh-ed25519" ||
    bytes.readUInt32BE(15) !== 32
  ) {
    throw new Error("Malformed ed25519 public key")
  }
  return `ssh-ed25519 ${match[1]}`
}

export function validateDescriptor(value, expected = identity(), now = Date.now()) {
  assertIdentity(value, expected)
  if (
    value.version !== 1 ||
    !privateIPv4(value.address) ||
    value.sshPort !== 2222 ||
    !/^e2e[0-9a-f]{16}$/.test(value.user) ||
    JSON.stringify(value.ports) !== JSON.stringify([18080]) ||
    !Number.isSafeInteger(value.expires) ||
    value.expires <= now ||
    value.expires > now + 15 * 60_000 ||
    !/^[a-f0-9]{40}$/.test(value.oxide ?? "") ||
    value.aztec !== "5.2.0"
  ) {
    throw new Error("Invalid or expired private E2E probe descriptor")
  }
  publicKey(value.hostKey)
  return value
}

export function userName(id = identity()) {
  return `e2e${createHash("sha256").update(JSON.stringify(id)).digest("hex").slice(0, 16)}`
}

export async function api(path, { raw = false } = {}) {
  const response = await fetch(`https://api.github.com/repos/${identity().repository}/${path}`, {
    headers: {
      "Authorization": `Bearer ${process.env.GITHUB_TOKEN}`,
      "Accept": "application/vnd.github+json",
      "X-GitHub-Api-Version": "2022-11-28",
    },
    redirect: raw ? "manual" : "follow",
    signal: AbortSignal.timeout(15_000),
  })
  if (raw) {
    if (response.status !== 302) throw new Error(`Artifact download: HTTP ${response.status}`)
    // The signed blob URL must not receive GITHUB_TOKEN.
    const url = new URL(response.headers.get("location"))
    if (url.protocol !== "https:") throw new Error("Artifact redirect must use HTTPS")
    const blob = await fetch(url, { signal: AbortSignal.timeout(15_000) })
    if (!blob.ok) throw new Error(`Artifact blob: HTTP ${blob.status}`)
    return Buffer.from(await blob.arrayBuffer())
  }
  if (!response.ok) throw new Error(`GitHub ${path}: HTTP ${response.status}`)
  return response.json()
}

export async function readArtifact(kind, filename) {
  const name = artifactName(kind)
  const { artifacts } = await api(
    `actions/runs/${identity().run}/artifacts?name=${name}&per_page=100`,
  )
  const matches = artifacts.filter((a) => a.name === name && !a.expired)
  if (!matches.length) return null
  if (matches.length !== 1 || matches[0].size_in_bytes > 16_384)
    throw new Error(`Invalid ${name} artifact`)
  const archive = await api(`actions/artifacts/${matches[0].id}/zip`, { raw: true })
  const dir = mkdtempSync(join(tmpdir(), "e2e-artifact-"))
  try {
    const path = join(dir, "artifact.zip")
    writeFileSync(path, archive, { mode: 0o600 })
    return JSON.parse(
      execFileSync("unzip", ["-p", path, filename], { maxBuffer: 16_384, encoding: "utf8" }),
    )
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
}

export async function waitForArtifact(kind, filename, timeoutMs) {
  const deadline = Date.now() + timeoutMs
  while (Date.now() < deadline) {
    const value = await readArtifact(kind, filename)
    if (value) return value
    await sleep(3000)
  }
  throw new Error(`Timed out waiting for ${artifactName(kind)}; rerun the entire E2E group`)
}

export const readJson = (path) => JSON.parse(readFileSync(path, "utf8"))
export const writeJson = (path, value) =>
  writeFileSync(path, `${JSON.stringify(value, null, 2)}\n`, { mode: 0o600 })
