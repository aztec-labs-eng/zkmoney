import { AztecAddress } from "@aztec/stdlib/aztec-address"
import { ContractArtifact } from "@aztec/stdlib/abi"
import { ContractInstanceWithAddress } from "@aztec/stdlib/contract"
import { Fr } from "@aztec/aztec.js/fields"
import { ContractName, IContractServiceStorage, MyscContractData, NetworkType } from "./types.js"

// NodeContractServiceStorage.ts
export class NodeContractServiceStorage implements IContractServiceStorage {
  // top‐level maps, keyed by network
  private artifactHashCache = new Map<ContractName, string>()
  private instanceCache = new Map<NetworkType, Map<AztecAddress, ContractInstanceWithAddress>>()
  private contractAddressMap = new Map<NetworkType, Map<ContractName, AztecAddress>>()
  private artifactCache = new Map<NetworkType, Map<ContractName, Promise<ContractArtifact>>>()
  private myscContractData = new Map<NetworkType, MyscContractData>()
  private classIdCache = new Map<NetworkType, Map<ContractName, Fr>>()

  constructor(private version: string, private network: NetworkType = "testnet") {}

  public switchNetwork(network: NetworkType) {
    this.network = network
  }

  async getLocalVersion(): Promise<string> {
    return this.version
  }

  async setLocalVersion(version: string): Promise<void> {
    this.version = version
  }

  //––– Helpers to lazily initialize per-network maps –––
  private ensureArtifactCache(): Map<ContractName, Promise<ContractArtifact>> {
    if (!this.artifactCache.has(this.network)) {
      this.artifactCache.set(this.network, new Map())
    }
    return this.artifactCache.get(this.network)!
  }

  private ensureAddressMap(): Map<ContractName, AztecAddress> {
    if (!this.contractAddressMap.has(this.network)) {
      this.contractAddressMap.set(this.network, new Map())
    }
    return this.contractAddressMap.get(this.network)!
  }

  private ensureInstanceCache(): Map<AztecAddress, ContractInstanceWithAddress> {
    if (!this.instanceCache.has(this.network)) {
      this.instanceCache.set(this.network, new Map())
    }
    return this.instanceCache.get(this.network)!
  }

  private ensureClassIdCache(): Map<ContractName, Fr> {
    if (!this.classIdCache.has(this.network)) {
      this.classIdCache.set(this.network, new Map())
    }
    return this.classIdCache.get(this.network)!
  }

  //--- Artifact Hash Cache –––
  async getArtifactHashCache(): Promise<Map<ContractName, string>> {
    return this.artifactHashCache
  }
  async setArtifactHashCache(name: ContractName, hash: string): Promise<void> {
    this.artifactHashCache.set(name, hash)
  }

  //––– Contract ClassID Cache –––
  async getContractClassIdCache(): Promise<Map<ContractName, Fr>> {
    return this.ensureClassIdCache()
  }
  async getContractClassId(name: ContractName): Promise<Fr | null> {
    return this.ensureClassIdCache().get(name) ?? null
  }
  async setContractClassId(name: ContractName, classId: Fr): Promise<void> {
    this.ensureClassIdCache().set(name, classId)
  }

  //––– Artifact cache –––
  getArtifactCache(): Map<ContractName, Promise<ContractArtifact>> {
    return this.ensureArtifactCache()
  }
  setArtifactCache(name: ContractName, artifactPromise: Promise<ContractArtifact>): void {
    this.ensureArtifactCache().set(name, artifactPromise)
  }

  //––– Address map –––
  async getContractAddressMap(): Promise<Map<ContractName, AztecAddress>> {
    return this.ensureAddressMap()
  }
  async getContractAddress(name: ContractName): Promise<AztecAddress | null> {
    return this.ensureAddressMap().get(name) ?? null
  }
  async setContractAddress(name: ContractName, address: AztecAddress): Promise<void> {
    this.ensureAddressMap().set(name, address)
  }
  async clearContractAddressMap(): Promise<void> {
    this.ensureAddressMap().clear()
  }

  //––– Instance cache –––
  async getInstanceCache(): Promise<Map<AztecAddress, ContractInstanceWithAddress>> {
    return this.ensureInstanceCache()
  }
  async setInstanceCache(
    address: AztecAddress,
    instance: ContractInstanceWithAddress,
  ): Promise<void> {
    this.ensureInstanceCache().set(address, instance)
  }

  async getMyscContractData(): Promise<MyscContractData | null> {
    return this.myscContractData.get(this.network) ?? null
  }
  async setMyscContractData(data: MyscContractData): Promise<void> {
    this.myscContractData.set(this.network, data)
  }

  async removeContract(name: ContractName): Promise<void> {
    const address = await this.getContractAddress(name)
    if (!address) return
    this.artifactHashCache.delete(name)
    this.ensureArtifactCache().delete(name)
    this.ensureAddressMap().delete(name)
    this.ensureInstanceCache().delete(address)
    this.ensureClassIdCache().delete(name)
    this.myscContractData.delete(this.network)
  }

  //––– Clear everything for *this* network –––
  async clear(): Promise<void> {
    this.version = ""
    this.artifactHashCache.clear()
    this.ensureArtifactCache().clear()
    this.ensureAddressMap().clear()
    this.ensureInstanceCache().clear()
    this.ensureClassIdCache().clear()
    this.myscContractData.delete(this.network)
  }

  async clearAll(): Promise<void> {
    // clear everything in memory storage
    this.artifactHashCache = new Map()
    this.artifactCache = new Map()
    this.contractAddressMap = new Map()
    this.instanceCache = new Map()
    this.classIdCache = new Map()
    this.myscContractData = new Map()
  }
}
