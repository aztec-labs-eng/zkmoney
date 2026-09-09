/**
 * Registry of retired contract artifacts by class id. Empty until a composition root registers a
 * table (the web wallet registers `@obsidion/contracts/vendored`); a root that never does — mobile
 * today — resolves every retired class as unvendored, and nothing here pulls the artifacts in.
 */
import { loadContractArtifact } from "@aztec/stdlib/abi"
import type { ContractArtifact } from "@aztec/stdlib/abi"
import type { NoirCompiledContract } from "@aztec/stdlib/noir"
import type { ContractFamily } from "@obsidion/core/constants"

export interface VendoredArtifactEntry {
  family: ContractFamily
  /** The interface this compile implements; one id per call-compatible API shape. */
  interfaceId: string
  /** Dynamic import of the wrapper module whose default export is the compiled Noir JSON. */
  load: () => Promise<{ default: unknown }>
}

/** Keyed by lowercase class id, newest first within a family. */
export type VendoredArtifactTable = Readonly<Record<string, VendoredArtifactEntry>>

export interface VendoredVersion {
  classId: string
  family: ContractFamily
  interfaceId: string
}

let table: Record<string, VendoredArtifactEntry> = {}
const loaded = new Map<string, Promise<ContractArtifact>>()

export function registerVendoredArtifacts(entries: VendoredArtifactTable): void {
  for (const [classId, entry] of Object.entries(entries)) table[classId.toLowerCase()] = entry
}

/** Test seam. */
export function resetVendoredArtifacts(): void {
  table = {}
  loaded.clear()
}

export function vendoredVersion(classId: string): VendoredVersion | undefined {
  const key = classId.toLowerCase()
  const entry = table[key]
  return entry ? { classId: key, family: entry.family, interfaceId: entry.interfaceId } : undefined
}

/** Every vendored version, optionally one family's, in registration order (newest first). */
export function vendoredVersions(family?: ContractFamily): VendoredVersion[] {
  return Object.entries(table)
    .filter(([, entry]) => !family || entry.family === family)
    .map(([classId, entry]) => ({ classId, family: entry.family, interfaceId: entry.interfaceId }))
}

/** The artifact for a vendored class id, loaded once; null when the class is not vendored. */
export function getVendoredArtifact(classId: string): Promise<ContractArtifact> | null {
  const key = classId.toLowerCase()
  const entry = table[key]
  if (!entry) return null
  let promise = loaded.get(key)
  if (!promise) {
    promise = entry.load().then((m) => loadContractArtifact(m.default as NoirCompiledContract))
    loaded.set(key, promise)
    promise.catch(() => {
      if (loaded.get(key) === promise) loaded.delete(key)
    })
  }
  return promise
}
