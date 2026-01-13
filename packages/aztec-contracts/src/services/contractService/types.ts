import { AztecAddress } from "@aztec/stdlib/aztec-address"
import { ContractArtifact } from "@aztec/stdlib/abi"
import { ContractInstanceWithAddress } from "@aztec/stdlib/contract"
import { Fr } from "@aztec/aztec.js/fields"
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

export type NetworkMap<T> = Record<NetworkType, Record<string, T>>

// FetchFunction type for pluggable fetch method
export type FetchFunction = (input: RequestInfo | URL, init?: RequestInit) => Promise<Response>

// IContractServiceStorage.ts
export interface IContractServiceStorage {
  getLocalVersion(): Promise<string>
  setLocalVersion(version: string): Promise<void>
  switchNetwork(network: NetworkType): void
  getArtifactCache(): Map<ContractName, Promise<ContractArtifact>>
  setArtifactCache(contract: ContractName, artifactPromise: Promise<ContractArtifact>): void
  getContractAddressMap(): Promise<Map<ContractName, AztecAddress>>
  getContractAddress(name: ContractName): Promise<AztecAddress | null>
  getInstanceCache(): Promise<Map<AztecAddress, ContractInstanceWithAddress>>
  setContractAddress(name: ContractName, address: AztecAddress): Promise<void>
  setInstanceCache(address: AztecAddress, instance: ContractInstanceWithAddress): Promise<void>
  getMyscContractData(): Promise<MyscContractData | null>
  setMyscContractData(data: MyscContractData): Promise<void>
  getArtifactHashCache(): Promise<Map<ContractName, string>>
  setArtifactHashCache(name: ContractName, hash: string): Promise<void>
  getContractClassIdCache(): Promise<Map<ContractName, Fr>>
  getContractClassId(name: ContractName): Promise<Fr | null>
  setContractClassId(name: ContractName, classId: Fr): Promise<void>
  removeContract(name: ContractName): Promise<void>
  clearContractAddressMap(): Promise<void>
  clear(): Promise<void>
  clearAll(): Promise<void>
}

export type ContractName = (typeof DEFAULT_CONTRACTS_NAME)[number]
