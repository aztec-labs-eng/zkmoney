import { AztecAddress } from "@aztec/stdlib/aztec-address"
import { ContractArtifact } from "@aztec/stdlib/abi"
import { DEFAULT_CONTRACTS_NAME } from "./constants.js"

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

export enum Network {
  TESTNET = "testnet",
  SANDBOX = "sandbox",
  MAINNET = "mainnet",
}

/** Alias for call sites that import `NetworkType` instead of `Network`. */
export type NetworkType = Network

export type NetworkMap<T> = Record<Network, Record<string, T>>

// IContractServiceStorage.ts
export interface IContractServiceStorage {
  getLocalVersion(): Promise<string>
  setLocalVersion(version: string): Promise<void>
  switchNetwork(network: NetworkType): void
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

export type ContractName = (typeof DEFAULT_CONTRACTS_NAME)[number]
