import AsyncStorage from "@react-native-async-storage/async-storage"
import { AztecAddress, ContractArtifact, ContractInstanceWithAddress } from "@aztec/aztec.js"
import {
  ContractName,
  IContractServiceStorage,
  MyscContractData,
  NetworkType,
  CONTRACT_SERVICE_VERSION,
} from "@obsidion/sdk"

// NetworkMap type for organizing data by network
type NetworkMap<T> = Record<NetworkType, Record<string, T>>

export class MobileContractServiceStorage implements IContractServiceStorage {
  private artifactCache = new Map<NetworkType, Map<ContractName, Promise<ContractArtifact>>>()
  private contractAddressCache = new Map<NetworkType, Map<ContractName, AztecAddress>>()
  private instanceCache = new Map<NetworkType, Map<AztecAddress, ContractInstanceWithAddress>>()
  private artifactHashCache = new Map<ContractName, string>()
  private myscContractDataCache = new Map<NetworkType, MyscContractData>()
  private versionCache: string = ""
  private isInitialized = false

  private readonly STORAGE_KEYS = {
    ARTIFACT_HASH: "obsidion_contracts_artifact_hash",
    INSTANCES: "obsidion_contracts_instances",
    ADDRESSES: "obsidion_contracts_addresses",
    MYSC: "obsidion_contracts_mysc",
    VERSION: "obsidion_contracts_version",
  }

  constructor(private network: NetworkType = "testnet") {
    this.initialize()
  }

  private async initialize(): Promise<void> {
    if (this.isInitialized) return

    try {
      // Load version
      const version = await AsyncStorage.getItem(this.STORAGE_KEYS.VERSION)
      this.versionCache = version || CONTRACT_SERVICE_VERSION

      if (!version) {
        await AsyncStorage.setItem(this.STORAGE_KEYS.VERSION, CONTRACT_SERVICE_VERSION)
      }

      // Load all data into cache
      await Promise.all([
        this.loadAddressesIntoCache(),
        this.loadInstancesIntoCache(),
        this.loadArtifactHashesIntoCache(),
        this.loadMyscDataIntoCache(),
      ])

      this.isInitialized = true
    } catch (error) {
      console.warn("Error initializing MobileContractServiceStorage:", error)
    }
  }

  private async loadAddressesIntoCache(): Promise<void> {
    try {
      const raw = await AsyncStorage.getItem(this.STORAGE_KEYS.ADDRESSES)
      if (!raw) return

      const allNetworks = JSON.parse(raw) as NetworkMap<string>
      for (const [networkType, addresses] of Object.entries(allNetworks)) {
        const networkMap = new Map<ContractName, AztecAddress>()
        for (const [name, address] of Object.entries(addresses)) {
          try {
            networkMap.set(name as ContractName, AztecAddress.fromString(address))
          } catch (error) {
            console.warn(`Error parsing address for ${name}:`, error)
          }
        }
        this.contractAddressCache.set(networkType as NetworkType, networkMap)
      }
    } catch (error) {
      console.warn("Error loading addresses into cache:", error)
    }
  }

  private async loadInstancesIntoCache(): Promise<void> {
    try {
      const raw = await AsyncStorage.getItem(this.STORAGE_KEYS.INSTANCES)
      if (!raw) return

      const allNetworks = JSON.parse(raw) as NetworkMap<ContractInstanceWithAddress>
      for (const [networkType, instances] of Object.entries(allNetworks)) {
        const networkMap = new Map<AztecAddress, ContractInstanceWithAddress>()
        for (const [address, instance] of Object.entries(instances)) {
          try {
            networkMap.set(AztecAddress.fromString(address), instance)
          } catch (error) {
            console.warn(`Error parsing instance address ${address}:`, error)
          }
        }
        this.instanceCache.set(networkType as NetworkType, networkMap)
      }
    } catch (error) {
      console.warn("Error loading instances into cache:", error)
    }
  }

  private async loadArtifactHashesIntoCache(): Promise<void> {
    try {
      const raw = await AsyncStorage.getItem(this.STORAGE_KEYS.ARTIFACT_HASH)
      if (!raw) return

      const hashes = JSON.parse(raw) as Record<string, string>
      for (const [name, hash] of Object.entries(hashes)) {
        this.artifactHashCache.set(name as ContractName, hash)
      }
    } catch (error) {
      console.warn("Error loading artifact hashes into cache:", error)
    }
  }

  private async loadMyscDataIntoCache(): Promise<void> {
    try {
      const raw = await AsyncStorage.getItem(this.STORAGE_KEYS.MYSC)
      if (!raw) return

      const allNetworks = JSON.parse(raw) as NetworkMap<MyscContractData>
      for (const [networkType, data] of Object.entries(allNetworks)) {
        this.myscContractDataCache.set(networkType as NetworkType, data)
      }
    } catch (error) {
      console.warn("Error loading mysc data into cache:", error)
    }
  }

  public switchNetwork(network: NetworkType) {
    this.network = network
  }

  async getLocalVersion(): Promise<string> {
    await this.initialize()
    return this.versionCache
  }

  async setLocalVersion(version: string): Promise<void> {
    this.versionCache = version
    try {
      await AsyncStorage.setItem(this.STORAGE_KEYS.VERSION, version)
    } catch (error) {
      console.warn("Error setting version in AsyncStorage:", error)
    }
  }

  private ensureArtifactCache(): Map<ContractName, Promise<ContractArtifact>> {
    if (!this.artifactCache.has(this.network)) {
      this.artifactCache.set(this.network, new Map())
    }
    return this.artifactCache.get(this.network)!
  }

  private ensureContractAddressCache(): Map<ContractName, AztecAddress> {
    if (!this.contractAddressCache.has(this.network)) {
      this.contractAddressCache.set(this.network, new Map())
    }
    return this.contractAddressCache.get(this.network)!
  }

  private ensureInstanceCache(): Map<AztecAddress, ContractInstanceWithAddress> {
    if (!this.instanceCache.has(this.network)) {
      this.instanceCache.set(this.network, new Map())
    }
    return this.instanceCache.get(this.network)!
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
    await this.initialize()
    return this.ensureContractAddressCache()
  }

  async getContractAddress(name: ContractName): Promise<AztecAddress | null> {
    await this.initialize()
    return this.ensureContractAddressCache().get(name) ?? null
  }

  async setContractAddress(name: ContractName, address: AztecAddress): Promise<void> {
    await this.initialize()
    this.ensureContractAddressCache().set(name, address)

    // Persist to AsyncStorage
    await this.persistAddresses()
  }

  private async persistAddresses(): Promise<void> {
    try {
      const raw = await AsyncStorage.getItem(this.STORAGE_KEYS.ADDRESSES)
      const allNetworks = raw ? (JSON.parse(raw) as NetworkMap<string>) : ({} as NetworkMap<string>)

      const networkAddresses: Record<string, string> = {}
      for (const [name, address] of this.ensureContractAddressCache().entries()) {
        networkAddresses[name] = address.toString()
      }

      allNetworks[this.network] = networkAddresses
      await AsyncStorage.setItem(this.STORAGE_KEYS.ADDRESSES, JSON.stringify(allNetworks))
    } catch (error) {
      console.warn("Error persisting addresses:", error)
    }
  }

  async clearContractAddressMap(): Promise<void> {
    this.ensureContractAddressCache().clear()
    await this.persistAddresses()
  }

  //––– Instances –––
  async getInstanceCache(): Promise<Map<AztecAddress, ContractInstanceWithAddress>> {
    await this.initialize()
    return this.ensureInstanceCache()
  }

  async setInstanceCache(
    address: AztecAddress,
    instance: ContractInstanceWithAddress,
  ): Promise<void> {
    await this.initialize()
    this.ensureInstanceCache().set(address, instance)

    // Persist to AsyncStorage
    await this.persistInstances()
  }

  private async persistInstances(): Promise<void> {
    try {
      const raw = await AsyncStorage.getItem(this.STORAGE_KEYS.INSTANCES)
      const allNetworks = raw
        ? (JSON.parse(raw) as NetworkMap<ContractInstanceWithAddress>)
        : ({} as NetworkMap<ContractInstanceWithAddress>)

      const networkInstances: Record<string, ContractInstanceWithAddress> = {}
      for (const [address, instance] of this.ensureInstanceCache().entries()) {
        networkInstances[address.toString()] = instance
      }

      allNetworks[this.network] = networkInstances
      await AsyncStorage.setItem(this.STORAGE_KEYS.INSTANCES, JSON.stringify(allNetworks))
    } catch (error) {
      console.warn("Error persisting instances:", error)
    }
  }

  //––– Artifact Hash Cache –––
  async getArtifactHashCache(): Promise<Map<ContractName, string>> {
    await this.initialize()
    return this.artifactHashCache
  }

  async setArtifactHashCache(name: ContractName, hash: string): Promise<void> {
    await this.initialize()
    this.artifactHashCache.set(name, hash)

    // Persist to AsyncStorage
    await this.persistArtifactHashes()
  }

  private async persistArtifactHashes(): Promise<void> {
    try {
      const hashes: Record<string, string> = {}
      for (const [name, hash] of this.artifactHashCache.entries()) {
        hashes[name] = hash
      }

      await AsyncStorage.setItem(this.STORAGE_KEYS.ARTIFACT_HASH, JSON.stringify(hashes))
    } catch (error) {
      console.warn("Error persisting artifact hashes:", error)
    }
  }

  //––– Mysc Contract Data –––
  async getMyscContractData(): Promise<MyscContractData | null> {
    await this.initialize()
    return this.myscContractDataCache.get(this.network) ?? null
  }

  async setMyscContractData(data: MyscContractData): Promise<void> {
    await this.initialize()
    this.myscContractDataCache.set(this.network, data)

    // Persist to AsyncStorage
    await this.persistMyscData()
  }

  private async persistMyscData(): Promise<void> {
    try {
      const raw = await AsyncStorage.getItem(this.STORAGE_KEYS.MYSC)
      const allNetworks = raw
        ? (JSON.parse(raw) as NetworkMap<MyscContractData>)
        : ({} as NetworkMap<MyscContractData>)

      const networkData: Record<string, MyscContractData> = {}
      for (const [network, data] of this.myscContractDataCache.entries()) {
        networkData[network] = data
      }

      for (const [network, data] of Object.entries(networkData)) {
        allNetworks[network as NetworkType] = data
      }

      await AsyncStorage.setItem(this.STORAGE_KEYS.MYSC, JSON.stringify(allNetworks))
    } catch (error) {
      console.warn("Error persisting mysc data:", error)
    }
  }

  async removeContract(name: ContractName): Promise<void> {
    const address = await this.getContractAddress(name)

    // Remove from caches
    this.artifactHashCache.delete(name)
    this.ensureArtifactCache().delete(name)
    this.ensureContractAddressCache().delete(name)
    if (address) {
      this.ensureInstanceCache().delete(address)
    }
    this.myscContractDataCache.delete(this.network)

    // Persist changes
    await Promise.all([
      this.persistAddresses(),
      this.persistInstances(),
      this.persistArtifactHashes(),
      this.persistMyscData(),
    ])
  }

  //––– Clear everything for *this* network –––
  async clear(): Promise<void> {
    this.versionCache = ""
    this.artifactHashCache.clear()
    this.ensureArtifactCache().clear()
    this.ensureContractAddressCache().clear()
    this.ensureInstanceCache().clear()
    this.myscContractDataCache.delete(this.network)

    // Persist changes
    await Promise.all([
      this.persistAddresses(),
      this.persistInstances(),
      this.persistArtifactHashes(),
      this.persistMyscData(),
      AsyncStorage.removeItem(this.STORAGE_KEYS.VERSION),
    ])
  }

  async clearAll(): Promise<void> {
    this.network = "testnet"
    this.versionCache = ""
    this.artifactCache = new Map()
    this.contractAddressCache = new Map()
    this.instanceCache = new Map()
    this.artifactHashCache = new Map()
    this.myscContractDataCache = new Map()

    await Promise.all([
      AsyncStorage.removeItem(this.STORAGE_KEYS.ARTIFACT_HASH),
      AsyncStorage.removeItem(this.STORAGE_KEYS.INSTANCES),
      AsyncStorage.removeItem(this.STORAGE_KEYS.ADDRESSES),
      AsyncStorage.removeItem(this.STORAGE_KEYS.MYSC),
      AsyncStorage.removeItem(this.STORAGE_KEYS.VERSION),
    ])
  }
}
