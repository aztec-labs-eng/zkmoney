// @obsidion/core/types — leaf type declarations for the obsidion workspace.
//
// Invariant: this module must not transitively import contract artifacts,
// any @obsidion workspace package, or @aztec/* runtime entry points.
// All @aztec/* references are type-only.

import type { AztecAddress } from "@aztec/stdlib/aztec-address"
import type { ContractArtifact } from "@aztec/stdlib/abi"
import type { DEFAULT_CONTRACTS_NAME } from "../constants/index.js"

// ── Network ──────────────────────────────────────────────────────────

// Re-export the runtime Network enum so its TYPE is reachable from the
// types subpath. The single declaration lives in ../constants/index.ts.
export { Network } from "../constants/index.js"
import type { Network } from "../constants/index.js"

/** Alias for call sites that import `NetworkType` instead of `Network`. */
export type NetworkType = Network

export type NetworkMap<T> = Record<Network, Record<string, T>>

// ── Contracts ────────────────────────────────────────────────────────

export type ContractName = (typeof DEFAULT_CONTRACTS_NAME)[number]

// Re-export the FPCPaymentType type identity from constants for the same
// reason — its runtime form lives there, but the type identity is reachable
// from the types subpath.
export { FPCPaymentType } from "../constants/index.js"

// ── Contract service ─────────────────────────────────────────────────

// FetchFunction type for pluggable fetch method
export type FetchFunction = (input: RequestInfo | URL, init?: RequestInit) => Promise<Response>

export interface ContractServiceOptions {
  useHardcodedArtifact: boolean
  useLocalArtifactForToken: boolean
  dirPath?: string
  fetchFunction?: FetchFunction
  /** Custom address registry URL (defaults to remote registry, use for sandbox local server) */
  addressRegistryURL?: string
  /** Custom artifact registry URL */
  artifactRegistryURL?: string
  /** Called after L1 addresses are fetched from registry (token, portal, factory) */
  onL1AddressesLoaded?: (addresses: {
    token: string
    portal: string
    factory: string
    resolver: string
  }) => void
}

/** @deprecated Use ContractServiceOptions instead */
export type ArtifactOptions = ContractServiceOptions

// IContractServiceStorage.ts
export interface IContractServiceStorage {
  getLocalVersion(): Promise<string>
  setLocalVersion(version: string): Promise<void>
  getArtifactCache(): Map<ContractName, Promise<ContractArtifact>>
  setArtifactCache(contract: ContractName, artifactPromise: Promise<ContractArtifact>): void
  getContractAddressMap(): Promise<Map<ContractName, AztecAddress>>
  getContractAddress(name: ContractName): Promise<AztecAddress | null>
  setContractAddress(name: ContractName, address: AztecAddress): Promise<void>
  getArtifactHashCache(): Promise<Map<ContractName, string>>
  setArtifactHashCache(name: ContractName, hash: string): Promise<void>
  removeContract(name: ContractName): Promise<void>
  clearContractAddressMap(): Promise<void>
  clear(): Promise<void>
  clearAll(): Promise<void>
}
