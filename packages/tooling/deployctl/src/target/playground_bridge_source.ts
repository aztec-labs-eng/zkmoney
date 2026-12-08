import { createHash } from "node:crypto"
import { readFileSync } from "node:fs"
import { dirname, join } from "node:path"

export type PlaygroundBridgeSelection = {
  bridgeManifestUrl: string
  deploymentId?: string
  primaryPortal?: string
}

type ApprovedSource = {
  profile: string
  bridgeManifestUrl: string
  l1: { chainId: number; genesisHash: string; registryAddress: string; registryCodeHash: string }
}

type Bridge = { key: string; bridgeId: string; portal: string }
type Snapshot = { file: string; sha256: string }

const HEX_ADDRESS = /^0x(?!0{40}$)[0-9a-f]{40}$/i
const UNIT_ID = /^[a-z0-9](?:[a-z0-9-]{0,30}[a-z0-9])?$/

function record(value: unknown, label: string): Record<string, unknown> {
  if (typeof value !== "object" || value === null || Array.isArray(value))
    throw new Error(`Invalid ${label}`)
  return value as Record<string, unknown>
}

function field(value: unknown, pattern: RegExp, label: string): string {
  if (typeof value !== "string" || !pattern.test(value)) throw new Error(`Invalid ${label}`)
  return value
}

function snapshotFile(sha256: string): string {
  return `bridge-${sha256}.json`
}

function sha256(bytes: Buffer): string {
  return createHash("sha256").update(bytes).digest("hex")
}

export function readPlaygroundBridgeSnapshot(targetFile: string, snapshot: Snapshot): Buffer {
  const digest = field(snapshot.sha256, /^[0-9a-f]{64}$/, "bridge snapshot SHA-256")
  if (snapshot.file !== snapshotFile(digest)) throw new Error("Invalid bridge snapshot file")
  const bytes = readFileSync(join(dirname(targetFile), snapshot.file))
  if (sha256(bytes) !== digest) throw new Error("Bridge snapshot SHA-256 mismatch")
  return bytes
}

function selectBridgeDeployment(
  bytes: Buffer,
  input: PlaygroundBridgeSelection,
  chainId: number,
  required: string[],
) {
  let parsed: unknown
  try {
    parsed = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes))
  } catch {
    throw new Error("Oxide bridge manifest is not valid UTF-8 JSON")
  }
  const release = record(parsed, "Oxide bridge release")
  if (release.schemaVersion !== "5" || !Array.isArray(release.deployments))
    throw new Error("Expected a schema-5 Oxide bridge release")

  const candidates = release.deployments
    .map((entry) => record(entry, "Oxide deployment"))
    .filter(
      (entry) => input.deploymentId === undefined || entry.deploymentId === input.deploymentId,
    )
  if (input.deploymentId !== undefined && candidates.length !== 1)
    throw new Error("Expected exactly one Oxide deployment with the selected ID")

  const ids = new Set<unknown>()
  const eligible = candidates.flatMap((entry) => {
    if (ids.has(entry.deploymentId)) throw new Error("Duplicate Oxide deployment ID")
    ids.add(entry.deploymentId)
    if (entry.deploymentType !== "oxide-bridge" || entry.chainId !== String(chainId)) return []
    const deploymentId = field(entry.deploymentId, UNIT_ID, "deployment ID")
    if (!Array.isArray(entry.bridges)) throw new Error(`Invalid bridge rows for ${deploymentId}`)
    const rows = new Map<string, Bridge>()
    const portals = new Set<string>()
    const bridgeIds = new Set<string>()
    for (const value of entry.bridges) {
      const row = record(value, "bridge row")
      const key = field(row.key, /^[a-z0-9]{1,12}$/, "bridge key")
      const bridgeId = field(row.bridgeId, UNIT_ID, "bridge ID")
      const portal = field(row.portal, HEX_ADDRESS, "bridge Portal").toLowerCase()
      if (rows.has(key) || portals.has(portal) || bridgeIds.has(bridgeId))
        throw new Error(`Duplicate bridge key, ID, or Portal in ${deploymentId}`)
      rows.set(key, { key, bridgeId, portal })
      portals.add(portal)
      bridgeIds.add(bridgeId)
    }
    const missing = required.filter((key) => !rows.has(key))
    if (missing.length > 0) {
      if (candidates.length === 1)
        throw new Error(`${deploymentId} is missing required wallet rows: ${missing.join(", ")}`)
      return []
    }
    const rollupVersion = field(entry.rollupVersion, /^(0|[1-9]\d{0,77})$/, "rollup version")
    if (BigInt(rollupVersion) >= 1n << 256n) throw new Error("Invalid rollup version")
    const dai = rows.get("dai")
    if (!dai) throw new Error(`${deploymentId} is missing the DAI wallet row`)
    return [
      {
        deploymentId,
        rollupVersion,
        bridges: required.map((key) => rows.get(key)!),
        primaryPortal: dai.portal,
      },
    ]
  })

  if (eligible.length === 0)
    throw new Error(
      `No eligible Sepolia Oxide bridge deployment with wallet rows: ${required.join(", ")}`,
    )
  let matches = eligible
  if (input.primaryPortal !== undefined) {
    const portal = field(input.primaryPortal, HEX_ADDRESS, "primary Portal").toLowerCase()
    matches = eligible.filter(({ primaryPortal }) => primaryPortal === portal)
    if (matches.length === 0) throw new Error("Primary Portal must match the DAI wallet row")
  }
  if (matches.length !== 1) throw new Error("Select an Oxide deployment ID")
  return matches[0]!
}

async function fetchRelease(url: string, fetcher: typeof fetch): Promise<Buffer> {
  try {
    const response = await fetcher(url, { redirect: "error", signal: AbortSignal.timeout(30_000) })
    if (!response.ok || !response.body) throw new Error()
    const reader = response.body.getReader()
    const chunks: Uint8Array[] = []
    let size = 0
    while (true) {
      const { value, done } = await reader.read()
      if (done) break
      size += value.byteLength
      if (size > 16 * 1024 * 1024) {
        await reader.cancel()
        throw new Error()
      }
      chunks.push(value)
    }
    return Buffer.concat(chunks, size)
  } catch {
    throw new Error("Could not fetch the approved Oxide bridge release")
  }
}

export async function resolvePlaygroundBridgeSource(
  root: string,
  input: PlaygroundBridgeSelection,
  options: { chainId: number; walletBridgeKeys: string[]; fetcher: typeof fetch },
) {
  const approved: ApprovedSource = JSON.parse(
    readFileSync(join(root, "targets/playground-sources/global-dev.json"), "utf8"),
  )
  if (
    input.bridgeManifestUrl !== approved.bridgeManifestUrl ||
    approved.l1.chainId !== options.chainId
  )
    throw new Error("Bridge manifest URL does not match an approved Sepolia Oxide source")
  const bytes = await fetchRelease(approved.bridgeManifestUrl, options.fetcher)
  const deployment = selectBridgeDeployment(
    bytes,
    input,
    approved.l1.chainId,
    options.walletBridgeKeys,
  )
  const digest = sha256(bytes)
  return {
    bytes,
    source: {
      ...approved,
      ...deployment,
      snapshot: { file: snapshotFile(digest), sha256: digest },
    },
  }
}
