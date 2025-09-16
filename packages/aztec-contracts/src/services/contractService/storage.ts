import { AztecAddress, ContractArtifact, ContractInstanceWithAddress } from "@aztec/aztec.js"
import { ContractName, IContractServiceStorage, MyscContractData, NetworkType } from "./types.js"
import { CONTRACT_SERVICE_VERSION } from "./constants.js"

/**
 * Factory function to create the appropriate storage implementation for the current environment
 * @param network - The network type
 * @returns The appropriate storage implementation
 */
export function createContractServiceStorage(
  network: NetworkType = "testnet",
): IContractServiceStorage {
  if (typeof window !== "undefined") {
    // Browser environment
    return new BrowserContractServiceStorage(network)
  } else {
    // Node.js environment
    return new NodeContractServiceStorage(CONTRACT_SERVICE_VERSION, network)
  }
}

// NodeContractServiceStorage.ts
export class NodeContractServiceStorage implements IContractServiceStorage {
  // top‐level maps, keyed by network
  private artifactHashCache = new Map<ContractName, string>()
  private instanceCache = new Map<NetworkType, Map<AztecAddress, ContractInstanceWithAddress>>()
  private contractAddressMap = new Map<NetworkType, Map<ContractName, AztecAddress>>()
  private artifactCache = new Map<NetworkType, Map<ContractName, Promise<ContractArtifact>>>()
  private myscContractData = new Map<NetworkType, MyscContractData>()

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

  //--- Artifact Hash Cache –––
  async getArtifactHashCache(): Promise<Map<ContractName, string>> {
    return this.artifactHashCache
  }
  async setArtifactHashCache(name: ContractName, hash: string): Promise<void> {
    this.artifactHashCache.set(name, hash)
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
    this.myscContractData.delete(this.network)
  }

  //––– Clear everything for *this* network –––
  async clear(): Promise<void> {
    this.version = ""
    this.artifactHashCache.clear()
    this.ensureArtifactCache().clear()
    this.ensureAddressMap().clear()
    this.ensureInstanceCache().clear()
    this.myscContractData.delete(this.network)
  }

  async clearAll(): Promise<void> {
    // clear everything in memory storage
    this.artifactHashCache = new Map()
    this.artifactCache = new Map()
    this.contractAddressMap = new Map()
    this.instanceCache = new Map()
    this.myscContractData = new Map()
  }
}

// BrowserContractServiceStorage.ts
type NetworkMap<T> = Record<NetworkType, Record<string, T>>

export class BrowserContractServiceStorage implements IContractServiceStorage {
  private artifactCache = new Map<NetworkType, Map<ContractName, Promise<ContractArtifact>>>()
  private readonly STORAGE_KEYS = {
    ARTIFACT_HASH: "obsidion_contracts_artifact_hash",
    INSTANCES: "obsidion_contracts_instances",
    ADDRESSES: "obsidion_contracts_addresses",
    MYSC: "obsidion_contracts_mysc",
    VERSION: "obsidion_contracts_version",
  }

  constructor(private network: NetworkType = "testnet") {
    // Initialize asynchronously - fire and forget
    this.initialize().catch((error) => {
      console.warn("Error initializing BrowserContractServiceStorage:", error)
    })
  }

  private async initialize() {
    const localVersion = await this.getLocalVersion()
    if (!localVersion) {
      await this.setLocalVersion(CONTRACT_SERVICE_VERSION)
    }
  }

  public switchNetwork(network: NetworkType) {
    this.network = network
  }

  async getLocalVersion(): Promise<string> {
    return localStorage.getItem(this.STORAGE_KEYS.VERSION) ?? ""
  }

  async setLocalVersion(version: string): Promise<void> {
    localStorage.setItem(this.STORAGE_KEYS.VERSION, version)
  }

  //––– Generic helpers to load/save a network-map from localStorage –––
  private loadMap<T>(key: keyof typeof this.STORAGE_KEYS): Record<string, T> {
    try {
      const raw = localStorage.getItem(this.STORAGE_KEYS[key])
      if (!raw) return {}
      const all = JSON.parse(raw) as NetworkMap<T>
      return (all[this.network] as Record<string, T>) ?? {}
    } catch (e) {
      console.warn(`Error loading ${key} for ${this.network}:`, e)
      return {}
    }
  }

  private saveMap<T>(
    key: keyof typeof this.STORAGE_KEYS,
    mapForThisNetwork: Record<string, T>,
  ): void {
    try {
      const raw = localStorage.getItem(this.STORAGE_KEYS[key])
      const all = raw ? (JSON.parse(raw) as NetworkMap<T>) : ({} as NetworkMap<T>)
      all[this.network] = mapForThisNetwork
      localStorage.setItem(this.STORAGE_KEYS[key], JSON.stringify(all))
    } catch (e) {
      console.warn(`Error saving ${key} for ${this.network}:`, e)
    }
  }

  private ensureArtifactCache(): Map<ContractName, Promise<ContractArtifact>> {
    if (!this.artifactCache.has(this.network)) {
      this.artifactCache.set(this.network, new Map())
    }
    return this.artifactCache.get(this.network)!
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
    const obj = this.loadMap<string>("ADDRESSES")
    return new Map(
      Object.entries(obj).map(([name, address]) => [
        name as ContractName,
        AztecAddress.fromString(address),
      ]),
    )
  }
  async getContractAddress(name: ContractName): Promise<AztecAddress | null> {
    const obj = this.loadMap<string>("ADDRESSES")
    return obj[name] ? AztecAddress.fromString(obj[name]) : null
  }
  async setContractAddress(name: ContractName, address: AztecAddress): Promise<void> {
    const obj = this.loadMap<string>("ADDRESSES")
    obj[name] = address.toString()
    this.saveMap("ADDRESSES", obj)
  }
  async clearContractAddressMap(): Promise<void> {
    this.saveMap("ADDRESSES", {})
  }

  //––– Instances –––
  async getInstanceCache(): Promise<Map<AztecAddress, ContractInstanceWithAddress>> {
    const obj = this.loadMap<ContractInstanceWithAddress>("INSTANCES")
    return new Map(
      Object.entries(obj).map(([address, instance]) => [
        AztecAddress.fromString(address),
        instance,
      ]),
    )
  }

  async setInstanceCache(
    address: AztecAddress,
    instance: ContractInstanceWithAddress,
  ): Promise<void> {
    const obj = this.loadMap<ContractInstanceWithAddress>("INSTANCES")
    obj[address.toString()] = instance
    this.saveMap("INSTANCES", obj)
  }

  //---Artifact Hash Cache –––
  async getArtifactHashCache(): Promise<Map<ContractName, string>> {
    return new Map(Object.entries(this.loadMap<string>("ARTIFACT_HASH"))) as Map<
      ContractName,
      string
    >
  }
  async setArtifactHashCache(name: ContractName, hash: string): Promise<void> {
    const obj = this.loadMap<string>("ARTIFACT_HASH")
    obj[name] = hash
    this.saveMap("ARTIFACT_HASH", obj)
  }

  //––– Mysc Contract Data –––
  async getMyscContractData(): Promise<MyscContractData | null> {
    const obj = this.loadMap<MyscContractData>("MYSC")
    return obj[this.network] ?? null
  }

  async setMyscContractData(data: MyscContractData): Promise<void> {
    const obj = this.loadMap<MyscContractData>("MYSC")
    obj[this.network] = data
    this.saveMap("MYSC", obj)
  }

  async removeContract(name: ContractName): Promise<void> {
    const address = await this.getContractAddress(name)
    if (!address) return

    const obj = this.loadMap<string>("ADDRESSES")
    delete obj[name]
    this.saveMap("ADDRESSES", obj)

    const obj2 = this.loadMap<string>("ARTIFACT_HASH")
    delete obj2[name]
    this.saveMap("ARTIFACT_HASH", obj2)

    const obj3 = this.loadMap<ContractInstanceWithAddress>("INSTANCES")
    delete obj3[address.toString()]
    this.saveMap("INSTANCES", obj3)

    // artifact cache
    this.ensureArtifactCache().delete(name)
  }

  //––– Clear everything for *this* network –––
  async clear(): Promise<void> {
    try {
      this.saveMap<string>("ARTIFACT_HASH", {})
      this.saveMap<ContractInstanceWithAddress>("INSTANCES", {})
      this.saveMap<MyscContractData>("MYSC", {})
      await this.clearContractAddressMap()
      this.artifactCache.clear()
      localStorage.removeItem(this.STORAGE_KEYS.VERSION)
    } catch (error) {
      console.warn("Error clearing localStorage:", error)
    }
  }

  async clearAll(): Promise<void> {
    this.network = "testnet"
    this.artifactCache = new Map()
    localStorage.removeItem(this.STORAGE_KEYS.ARTIFACT_HASH)
    localStorage.removeItem(this.STORAGE_KEYS.INSTANCES)
    localStorage.removeItem(this.STORAGE_KEYS.ADDRESSES)
    localStorage.removeItem(this.STORAGE_KEYS.MYSC)
    localStorage.removeItem(this.STORAGE_KEYS.VERSION)
  }
}
