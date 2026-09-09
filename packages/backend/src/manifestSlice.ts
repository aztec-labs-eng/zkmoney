/**
 * The deployment manifest's contracts slice — the shape publish-manifest.sh embeds under
 * versions[].contracts / versions[].vkeys — plus the envelope the deploy hands it.
 *
 * A class id is a pure function of an artifact, so the deploy computes it from the artifact it
 * actually deployed with rather than inferring it later from an address record. Oxide-owned
 * addresses (the account factory included) are reached through the manifest pointer at read time
 * and are never copied here.
 *
 * Nothing here imports a workspace package at runtime, so the slice can be exercised in a checkout
 * with no built packages and no compiled contract artifacts.
 */

import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs"
import { dirname } from "node:path"
import { SchnorrInitializerlessAccountContractArtifact } from "@aztec/accounts/schnorr"
import type { ContractArtifact } from "@aztec/stdlib/abi"
import { getContractClassFromArtifact } from "@aztec/stdlib/contract"
import { CURRENT_INTERFACE_IDS, isContractFamily } from "@obsidion/core/constants"
import type { ContractName } from "@obsidion/core/types"

/** Catalog contracts the manifest publishes; each entry's class id comes from that artifact. */
const CATALOG_ENTRIES = [
  "sponsorFPC",
  "oidcKeyRegistry",
  "passwordFPC",
  "claimFpc",
  "paylinkDirect",
  "paylinkEmail",
  "obsidionAccountAlpha",
] as const satisfies readonly ContractName[]

/**
 * The admin's class is an Aztec account contract, not a catalog entry. It lives here so the
 * deploy and the published provenance can only ever name the same artifact.
 */
export const ADMIN_ACCOUNT_ARTIFACT = SchnorrInitializerlessAccountContractArtifact

/** Entries pinned by class alone — no canonical instance is ever deployed for them. */
const CLASS_ONLY = ["paylinkDirect", "paylinkEmail", "obsidionAccountAlpha"] as const

/**
 * Entries the deploy can publish an instance of. An address for anything else is refused rather
 * than copied through: `oxideToken` is not a manifest entry at all, so it cannot be reached
 * even by a caller that resolves a class id for it.
 */
const INSTANCE_ENTRIES: ReadonlySet<string> = new Set([
  "adminAccount",
  ...CATALOG_ENTRIES.filter((name) => !(CLASS_ONLY as readonly string[]).includes(name)),
])

/** Every manifest entry's artifact, keyed by manifest name. */
export function manifestArtifacts(
  catalog: Partial<Record<ContractName, ContractArtifact>>,
): Record<string, ContractArtifact> {
  const artifacts: Record<string, ContractArtifact> = { adminAccount: ADMIN_ACCOUNT_ARTIFACT }
  for (const name of CATALOG_ENTRIES) {
    const artifact = catalog[name]
    if (!artifact) {
      throw new Error(`no artifact supplied for manifest entry "${name}"`)
    }
    artifacts[name] = artifact
  }
  return artifacts
}

export async function manifestClassIds(
  artifacts: Record<string, ContractArtifact>,
): Promise<Record<string, string>> {
  const entries = await Promise.all(
    Object.entries(artifacts).map(
      async ([name, artifact]) =>
        [name, (await getContractClassFromArtifact(artifact)).id.toString()] as const,
    ),
  )
  return Object.fromEntries(entries)
}

export interface ClaimFpcMeta {
  configHash?: string
  policyManifest?: unknown
  /**
   * Instances displaced by an oxide portal roll. Each still sponsors the calls its immutable
   * policy pins (the retired generation's token/broadcaster), so clients keep them selectable
   * for cross-generation flows like the intra-rollup migration.
   */
  retired?: RetiredClaimFpcGeneration[]
}

export interface RetiredClaimFpcGeneration {
  address: string
  policyManifest: unknown
}

/**
 * The retired list a new envelope should carry, given the previous one at the same slice path:
 * the previous retired entries plus the previous live claimFpc when the address moved. Deduped by
 * address — a fresh sandbox chain reuses the canonical address with a different config, and the
 * record being displaced is the live one, so a same-address hit replaces. Entries equal to the new
 * live address are dropped (crash-after-retire leaves one behind).
 */
export function carryRetiredClaimFpc(
  previous: ManifestEnvelope | undefined,
  currentAddress: string,
): RetiredClaimFpcGeneration[] {
  const prevRecord = previous?.contracts?.claimFpc as
    | { address?: string; meta?: { policyManifest?: unknown; retired?: unknown } }
    | undefined
  const carried = Array.isArray(prevRecord?.meta?.retired) ? prevRecord.meta.retired : []
  carried.forEach((item, i) => assertRetiredRecord(item, `claimFpc.meta.retired[${i}]`))
  const list = [...carried]
  const prevAddress = prevRecord?.address
  const prevManifest = prevRecord?.meta?.policyManifest
  if (prevAddress && prevManifest && prevAddress.toLowerCase() !== currentAddress.toLowerCase()) {
    const hit = list.findIndex((r) => r.address.toLowerCase() === prevAddress.toLowerCase())
    if (hit >= 0) list[hit] = { address: prevAddress, policyManifest: prevManifest }
    else list.push({ address: prevAddress, policyManifest: prevManifest })
  }
  return list.filter((r) => r.address.toLowerCase() !== currentAddress.toLowerCase())
}

export interface ManifestSliceInput {
  classIds: Record<string, string>
  /** Manifest entry → L2 address, holding only what this run deployed. */
  addresses: Record<string, string>
  claimFpcMeta?: ClaimFpcMeta
  zkJwtVkeyHash: string
}

export interface ManifestSlice {
  contracts: Record<string, unknown>
  vkeys: { zkJwtVkeyHash: string }
}

/** Provenance of the oxide read this deployment bound itself to. */
export interface ManifestOxideProvenance {
  manifestUrl: string
  portal: string
  timestamp: string
  /** The entry's commit, only when it names one — oxide's local builds publish a placeholder. */
  gitSha?: string
}

const FULL_GIT_SHA = /^[0-9a-f]{40}$/

export function manifestOxideProvenance(read: {
  manifestUrl: string
  tuple: { timestamp: string; gitSha: string; portal: string }
}): ManifestOxideProvenance {
  const { manifestUrl, tuple } = read
  return {
    manifestUrl,
    portal: tuple.portal,
    timestamp: tuple.timestamp,
    ...(FULL_GIT_SHA.test(tuple.gitSha) && !/^0{40}$/.test(tuple.gitSha)
      ? { gitSha: tuple.gitSha }
      : {}),
  }
}

export interface ManifestEnvelope extends ManifestSlice {
  network: string
  slot: string
  gitSha: string
  oxide: ManifestOxideProvenance
}

export interface ManifestHandoff {
  slicePath: string
  gitSha: string
}

/**
 * The profile handoff is an optional pair — a deploy given neither is chain-only (the on-chain
 * inventory is the record). Half of it is an error the caller resolves before any chain work, not
 * after a completed deployment.
 */
export function resolveManifestHandoff(options: {
  manifestSlicePath?: string
  sourceCommit?: string
}): ManifestHandoff | undefined {
  const { manifestSlicePath, sourceCommit } = options
  if (!manifestSlicePath && !sourceCommit) return undefined
  if (!manifestSlicePath || !sourceCommit) {
    throw new Error(
      "manifestSlicePath and sourceCommit come as a pair — pass both to emit the deployment " +
        "manifest's contracts envelope, or neither for a chain-only deploy",
    )
  }
  return { slicePath: manifestSlicePath, gitSha: sourceCommit }
}

export function buildManifestSlice(input: ManifestSliceInput): ManifestSlice {
  const contracts: Record<string, unknown> = {}

  for (const name of CLASS_ONLY) {
    const interfaceId = interfaceIdFor(name)
    contracts[name] = {
      classId: classIdFor(input.classIds, name),
      ...(interfaceId ? { meta: { interfaceId } } : {}),
    }
  }

  for (const [name, address] of Object.entries(input.addresses)) {
    if (!INSTANCE_ENTRIES.has(name)) {
      throw new Error(`"${name}" is not a manifest entry the deploy publishes an instance of`)
    }
    const record: Record<string, unknown> = { address, classId: classIdFor(input.classIds, name) }
    const interfaceId = interfaceIdFor(name)
    const meta = {
      ...(name === "claimFpc" ? claimFpcMeta(input.claimFpcMeta) : {}),
      ...(interfaceId ? { interfaceId } : {}),
    }
    if (Object.keys(meta).length > 0) record.meta = meta
    contracts[name] = record
  }

  return { contracts, vkeys: { zkJwtVkeyHash: input.zkJwtVkeyHash } }
}

/** The interface this deploy's artifact implements, for the families a later build may need to version. */
function interfaceIdFor(name: string): string | undefined {
  return isContractFamily(name) ? CURRENT_INTERFACE_IDS[name] : undefined
}

/** Atomic so the publisher can never read a torn envelope. */
const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value)

const L2_ADDRESS = /^0x[0-9a-fA-F]{64}$/

function assertRetiredRecord(
  value: unknown,
  where: string,
): asserts value is RetiredClaimFpcGeneration {
  if (!isRecord(value) || typeof value.address !== "string" || value.policyManifest == null) {
    throw new Error(`${where} is not a {address, policyManifest} record`)
  }
}

function assertRetiredList(retired: unknown, where: string): void {
  if (!Array.isArray(retired)) throw new Error(`${where} is not an array`)
  const seen = new Set<string>()
  retired.forEach((item, i) => {
    assertRetiredRecord(item, `${where}[${i}]`)
    if (!L2_ADDRESS.test(item.address))
      throw new Error(`${where}[${i}].address is not a 32-byte address`)
    const key = item.address.toLowerCase()
    if (seen.has(key)) throw new Error(`${where} lists ${item.address} twice`)
    seen.add(key)
  })
}

/**
 * The seed's ClaimFPC record must have the shape the carry reads — 32-byte addresses, a policy on
 * every record, one entry per retired address — or the deploy stops before any chain call. What a
 * policy manifest means is its consumer's business.
 */
function assertSeedClaimFpc(envelope: unknown, path: string): void {
  if (!isRecord(envelope) || !isRecord(envelope.contracts)) {
    throw new Error(`seed envelope ${path} has no contracts map`)
  }
  const record = envelope.contracts.claimFpc
  if (record === undefined) return
  const where = `seed envelope ${path}: contracts.claimFpc`
  if (!isRecord(record) || typeof record.address !== "string") {
    throw new Error(`${where} has no string address`)
  }
  if (!L2_ADDRESS.test(record.address)) throw new Error(`${where}.address is not a 32-byte address`)
  if (record.meta === undefined) return
  if (!isRecord(record.meta)) throw new Error(`${where}.meta is not an object`)
  if (record.meta.policyManifest == null) throw new Error(`${where}.meta has no policyManifest`)
  if (record.meta.retired !== undefined)
    assertRetiredList(record.meta.retired, `${where}.meta.retired`)
}

export function readSeedEnvelope(path: string): ManifestEnvelope | undefined {
  if (!existsSync(path)) return undefined
  const envelope: unknown = JSON.parse(readFileSync(path, "utf8"))
  assertSeedClaimFpc(envelope, path)
  return envelope as ManifestEnvelope
}

export function writeManifestEnvelope(path: string, envelope: ManifestEnvelope): void {
  mkdirSync(dirname(path), { recursive: true })
  const staging = `${path}.tmp`
  writeFileSync(staging, JSON.stringify(envelope))
  renameSync(staging, path)
}

function classIdFor(classIds: Record<string, string>, name: string): string {
  const classId = classIds[name]
  if (!classId) throw new Error(`no class id resolved for manifest entry "${name}"`)
  return classId
}

function claimFpcMeta(meta: ClaimFpcMeta | undefined): Record<string, unknown> | undefined {
  const record: Record<string, unknown> = {}
  if (meta?.configHash) record.configHash = meta.configHash
  if (meta?.policyManifest) record.policyManifest = meta.policyManifest
  if (meta?.retired?.length) record.retired = meta.retired
  return Object.keys(record).length > 0 ? record : undefined
}
