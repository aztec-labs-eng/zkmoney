import AsyncStorage from "@react-native-async-storage/async-storage"
import { AztecAddress, ContractArtifact, ContractInstanceWithAddress } from "@aztec/aztec.js"
import {
  ContractName,
  IContractServiceStorage,
  MyscContractData,
  NetworkType,
  CONTRACT_SERVICE_VERSION,
  NetworkMap,
} from "@obsidion/sdk"

export class MobileContractServiceStorage implements IContractServiceStorage {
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
      console.warn("Error initializing MobileContractServiceStorage:", error)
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
    try {
      return (await AsyncStorage.getItem(this.STORAGE_KEYS.VERSION)) ?? ""
    } catch (error) {
      console.warn("Error getting local version:", error)
      return ""
    }
  }

  async setLocalVersion(version: string): Promise<void> {
    try {
      await AsyncStorage.setItem(this.STORAGE_KEYS.VERSION, version)
    } catch (error) {
      console.warn("Error setting local version:", error)
    }
  }

  //––– Generic helpers to load/save a network-map from AsyncStorage –––
  private async loadMap<T>(key: keyof typeof this.STORAGE_KEYS): Promise<Record<string, T>> {
    try {
      const raw = await AsyncStorage.getItem(this.STORAGE_KEYS[key])
      if (!raw) return {}
      const all = JSON.parse(raw) as NetworkMap<T>
      return (all[this.network] as Record<string, T>) ?? {}
    } catch (e) {
      console.warn(`Error loading ${key} for ${this.network}:`, e)
      return {}
    }
  }

  private async saveMap<T>(
    key: keyof typeof this.STORAGE_KEYS,
    mapForThisNetwork: Record<string, T>,
  ): Promise<void> {
    try {
      const raw = await AsyncStorage.getItem(this.STORAGE_KEYS[key])
      const all = raw ? (JSON.parse(raw) as NetworkMap<T>) : ({} as NetworkMap<T>)
      all[this.network] = mapForThisNetwork
      await AsyncStorage.setItem(this.STORAGE_KEYS[key], JSON.stringify(all))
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
    const obj = await this.loadMap<string>("ADDRESSES")
    return new Map(
      Object.entries(obj).map(([name, address]) => [
        name as ContractName,
        AztecAddress.fromString(address),
      ]),
    )
  }
  async getContractAddress(name: ContractName): Promise<AztecAddress | null> {
    const obj = await this.loadMap<string>("ADDRESSES")
    return obj[name] ? AztecAddress.fromString(obj[name]) : null
  }
  async setContractAddress(name: ContractName, address: AztecAddress): Promise<void> {
    const obj = await this.loadMap<string>("ADDRESSES")
    obj[name] = address.toString()
    await this.saveMap("ADDRESSES", obj)
  }
  async clearContractAddressMap(): Promise<void> {
    await this.saveMap("ADDRESSES", {})
  }

  //––– Instances –––
  async getInstanceCache(): Promise<Map<AztecAddress, ContractInstanceWithAddress>> {
    const obj = await this.loadMap<ContractInstanceWithAddress>("INSTANCES")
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
    const obj = await this.loadMap<ContractInstanceWithAddress>("INSTANCES")
    obj[address.toString()] = instance
    await this.saveMap("INSTANCES", obj)
  }

  //---Artifact Hash Cache –––
  async getArtifactHashCache(): Promise<Map<ContractName, string>> {
    return new Map(Object.entries(await this.loadMap<string>("ARTIFACT_HASH"))) as Map<
      ContractName,
      string
    >
  }
  async setArtifactHashCache(name: ContractName, hash: string): Promise<void> {
    const obj = await this.loadMap<string>("ARTIFACT_HASH")
    obj[name] = hash
    await this.saveMap("ARTIFACT_HASH", obj)
  }

  //––– Mysc Contract Data –––
  async getMyscContractData(): Promise<MyscContractData | null> {
    const obj = await this.loadMap<MyscContractData>("MYSC")
    return obj[this.network] ?? null
  }

  async setMyscContractData(data: MyscContractData): Promise<void> {
    const obj = await this.loadMap<MyscContractData>("MYSC")
    obj[this.network] = data
    await this.saveMap("MYSC", obj)
  }

  async removeContract(name: ContractName): Promise<void> {
    const address = await this.getContractAddress(name)
    if (!address) return

    const obj = await this.loadMap<string>("ADDRESSES")
    delete obj[name]
    await this.saveMap("ADDRESSES", obj)

    const obj2 = await this.loadMap<string>("ARTIFACT_HASH")
    delete obj2[name]
    await this.saveMap("ARTIFACT_HASH", obj2)

    const obj3 = await this.loadMap<ContractInstanceWithAddress>("INSTANCES")
    delete obj3[address.toString()]
    await this.saveMap("INSTANCES", obj3)

    // artifact cache
    this.ensureArtifactCache().delete(name)
  }

  //––– Clear everything for *this* network –––
  async clear(): Promise<void> {
    try {
      await this.saveMap<string>("ARTIFACT_HASH", {})
      await this.saveMap<ContractInstanceWithAddress>("INSTANCES", {})
      await this.saveMap<MyscContractData>("MYSC", {})
      await this.clearContractAddressMap()
      this.artifactCache.clear()
      await AsyncStorage.removeItem(this.STORAGE_KEYS.VERSION)
    } catch (error) {
      console.warn("Error clearing AsyncStorage:", error)
    }
  }

  async clearAll(): Promise<void> {
    this.network = "testnet"
    this.artifactCache = new Map()
    await AsyncStorage.removeItem(this.STORAGE_KEYS.ARTIFACT_HASH)
    await AsyncStorage.removeItem(this.STORAGE_KEYS.INSTANCES)
    await AsyncStorage.removeItem(this.STORAGE_KEYS.ADDRESSES)
    await AsyncStorage.removeItem(this.STORAGE_KEYS.MYSC)
    await AsyncStorage.removeItem(this.STORAGE_KEYS.VERSION)
  }
}
