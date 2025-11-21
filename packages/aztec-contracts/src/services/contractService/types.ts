import { AztecAddress } from "@aztec/stdlib/aztec-address"
import { ContractArtifact } from "@aztec/stdlib/abi"
import { ContractInstanceWithAddress } from "@aztec/stdlib/contract"
import { DEFAULT_CONTRACTS_NAME } from "./constants.js"

export interface MyscContractData {
  obsidionDeployerFPCSigningKey: string
  burnerContract: boolean
}

export interface ArtifactOptions {
  useHardcodedArtifact: boolean
  useLocalArtifactForToken: boolean
  dirPath?: string
}

export type NetworkType = "testnet" | "sandbox" | "mainnet"

// FetchFunction type for pluggable fetch method
export type FetchFunction = (input: RequestInfo | URL, init?: RequestInit) => Promise<Response>

// IContractServiceStorage.ts
export interface IContractServiceStorage {
  getLocalVersion(): string
  setLocalVersion(version: string): void
  switchNetwork(network: NetworkType): void
  getArtifactCache(): Map<ContractName, Promise<ContractArtifact>>
  setArtifactCache(contract: ContractName, artifactPromise: Promise<ContractArtifact>): void
  getContractAddressMap(): Map<ContractName, AztecAddress>
  getContractAddress(name: ContractName): AztecAddress | null
  getInstanceCache(): Map<AztecAddress, ContractInstanceWithAddress>
  setContractAddress(name: ContractName, address: AztecAddress): void
  setInstanceCache(address: AztecAddress, instance: ContractInstanceWithAddress): void
  getMyscContractData(): MyscContractData | null
  setMyscContractData(data: MyscContractData): void
  getArtifactHashCache(): Map<ContractName, string>
  setArtifactHashCache(name: ContractName, hash: string): void
  removeContract(name: ContractName): void
  clearContractAddressMap(): void
  clear(): void
  clearAll(): void
}

export type ContractName = (typeof DEFAULT_CONTRACTS_NAME)[number]
