import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs"
import { dirname } from "node:path"
import { SchnorrInitializerlessAccountContractArtifact } from "@aztec-labs/accounts/schnorr"
import type { ContractArtifact } from "@aztec-labs/stdlib/abi"
import { getContractClassFromArtifact } from "@aztec-labs/stdlib/contract"
import type { ContractName } from "@obsidion/core/types"

const CATALOG_ENTRIES = [
  "sponsorFPC",
  "oidcKeyRegistry",
  "passwordFPC",
  "claimFpc",
  "paylinkDirect",
  "paylinkEmail",
  "obsidionAccountAlpha",
  "linkLocator",
  "noticeboard",
] as const satisfies readonly ContractName[]

export const ADMIN_ACCOUNT_ARTIFACT = SchnorrInitializerlessAccountContractArtifact

const CLASS_ONLY = [
  "paylinkDirect",
  "paylinkEmail",
  "obsidionAccountAlpha",
  "linkLocator",
  "noticeboard",
] as const

const INSTANCE_ENTRIES: ReadonlySet<string> = new Set([
  "adminAccount",
  ...CATALOG_ENTRIES.filter((name) => !(CLASS_ONLY as readonly string[]).includes(name)),
])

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
  retired?: RetiredClaimFpcGeneration[]
}

export interface RetiredClaimFpcGeneration {
  address: string
  policyManifest: unknown
}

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
  addresses: Record<string, string>
  claimFpcMeta?: ClaimFpcMeta
}

export interface ManifestSlice {
  contracts: Record<string, unknown>
}

export interface ManifestOxideProvenance {
  rollupVersion?: string
  manifestUrl: string
  portal: string
  timestamp: string
  gitSha?: string
}

const FULL_GIT_SHA = /^[0-9a-f]{40}$/

export function manifestOxideProvenance(read: {
  manifestUrl: string
  tuple: { timestamp: string; gitSha: string; portal: string; rollupVersion?: string }
}): ManifestOxideProvenance {
  const { manifestUrl, tuple } = read
  return {
    manifestUrl,
    portal: tuple.portal,
    timestamp: tuple.timestamp,
    ...(tuple.rollupVersion ? { rollupVersion: tuple.rollupVersion } : {}),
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
    contracts[name] = { classId: classIdFor(input.classIds, name) }
  }

  for (const [name, address] of Object.entries(input.addresses)) {
    if (!INSTANCE_ENTRIES.has(name)) {
      throw new Error(`"${name}" is not a manifest entry the deploy publishes an instance of`)
    }
    const record: Record<string, unknown> = { address, classId: classIdFor(input.classIds, name) }
    if (name === "claimFpc") {
      const meta = claimFpcMeta(input.claimFpcMeta)
      if (meta) record.meta = meta
    }
    contracts[name] = record
  }

  return { contracts }
}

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
