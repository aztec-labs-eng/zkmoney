import AsyncStorage from "@react-native-async-storage/async-storage"
import {
  ContractName,
  IContractServiceStorage,
  NetworkType,
  Network,
  NetworkMap,
  type CachedOxideTuple,
} from "@obsidion/sdk"
import { contractServiceVersionForBoot } from "@obsidion/front-core"
import { ContractArtifact } from "@aztec/stdlib/abi"
import { AztecAddress } from "@aztec/stdlib/aztec-address"
import { logger } from "@/utils/logger"

export class MobileContractServiceStorage implements IContractServiceStorage {
  private artifactCache = new Map<NetworkType, Map<ContractName, Promise<ContractArtifact>>>()
  private readonly STORAGE_KEYS = {
    ARTIFACT_HASH: "obsidion_contracts_artifact_hash",
    ADDRESSES: "obsidion_contracts_addresses",
    VERSION: "obsidion_contracts_version",
    OXIDE_TUPLE: "obsidion_oxide_tuple_cache",
  }

  // Memory fallback for when AsyncStorage is not available
  private memoryFallback = new Map<string, string>()
  private useMemoryFallback = false
  private initialized = false

  constructor(private network: NetworkType = Network.TESTNET) {
    // Initialize asynchronously - fire and forget
    this.initialize().catch((error) => {
      logger.warn("Error initializing MobileContractServiceStorage:", error)
    })
  }

  private async ensureInitialized() {
    if (this.initialized) return

    try {
      // Test if AsyncStorage is working by trying to set a test key
      await AsyncStorage.setItem("@obsidion:contracts:test", "test")
      await AsyncStorage.removeItem("@obsidion:contracts:test")
      this.initialized = true
    } catch (error) {
      // console.warn("AsyncStorage not available for contracts, using in-memory fallback:", error)
      this.useMemoryFallback = true
      this.initialized = true
    }
  }

  private async initialize() {
    await this.ensureInitialized()
    const localVersion = await this.getLocalVersion()
    // Version follows the canonical generation's registry slot (v4 → "0.0.2"),
    // not the live-core constant. Also corrects a stale value from another
    // generation (e.g. a device left at v5's "0.0.3" from before this fix), so a
    // v4-canonical device reads v4's deployed contracts.
    const resolved = contractServiceVersionForBoot(localVersion)
    if (resolved !== localVersion) {
      await this.setLocalVersion(resolved)
    }
  }

  async getLocalVersion(): Promise<string> {
    await this.ensureInitialized()

    if (this.useMemoryFallback) {
      return this.memoryFallback.get(this.STORAGE_KEYS.VERSION) ?? ""
    }

    try {
      return (await AsyncStorage.getItem(this.STORAGE_KEYS.VERSION)) ?? ""
    } catch (error) {
      logger.warn("Error getting local version, falling back to memory:", error)
      this.useMemoryFallback = true
      return this.memoryFallback.get(this.STORAGE_KEYS.VERSION) ?? ""
    }
  }

  async setLocalVersion(version: string): Promise<void> {
    await this.ensureInitialized()

    if (this.useMemoryFallback) {
      this.memoryFallback.set(this.STORAGE_KEYS.VERSION, version)
      return
    }

    try {
      await AsyncStorage.setItem(this.STORAGE_KEYS.VERSION, version)
    } catch (error) {
      logger.warn("Error setting local version, falling back to memory:", error)
      this.useMemoryFallback = true
      this.memoryFallback.set(this.STORAGE_KEYS.VERSION, version)
    }
  }

  //––– Generic helpers to load/save a network-map from AsyncStorage –––
  private async loadMap<T>(key: keyof typeof this.STORAGE_KEYS): Promise<Record<string, T>> {
    await this.ensureInitialized()

    if (this.useMemoryFallback) {
      const raw = this.memoryFallback.get(this.STORAGE_KEYS[key])
      if (!raw) return {}
      try {
        const all = JSON.parse(raw) as NetworkMap<T>
        return (all[this.network] as Record<string, T>) ?? {}
      } catch (e) {
        return {}
      }
    }

    try {
      const raw = await AsyncStorage.getItem(this.STORAGE_KEYS[key])
      if (!raw) return {}
      const all = JSON.parse(raw) as NetworkMap<T>
      return (all[this.network] as Record<string, T>) ?? {}
    } catch (e) {
      logger.warn(`Error loading ${key} for ${this.network}, falling back to memory:`, e)
      this.useMemoryFallback = true
      const raw = this.memoryFallback.get(this.STORAGE_KEYS[key])
      if (!raw) return {}
      try {
        const all = JSON.parse(raw) as NetworkMap<T>
        return (all[this.network] as Record<string, T>) ?? {}
      } catch (parseError) {
        return {}
      }
    }
  }

  private async saveMap<T>(
    key: keyof typeof this.STORAGE_KEYS,
    mapForThisNetwork: Record<string, T>,
  ): Promise<void> {
    await this.ensureInitialized()

    const prepareData = (existingRaw: string | null | undefined): string => {
      const all = existingRaw ? (JSON.parse(existingRaw) as NetworkMap<T>) : ({} as NetworkMap<T>)
      all[this.network] = mapForThisNetwork
      return JSON.stringify(all)
    }

    if (this.useMemoryFallback) {
      const raw = this.memoryFallback.get(this.STORAGE_KEYS[key])
      const newData = prepareData(raw)
      this.memoryFallback.set(this.STORAGE_KEYS[key], newData)
      return
    }

    try {
      const raw = await AsyncStorage.getItem(this.STORAGE_KEYS[key])
      const newData = prepareData(raw)
      await AsyncStorage.setItem(this.STORAGE_KEYS[key], newData)
    } catch (e) {
      logger.warn(`Error saving ${key} for ${this.network}, falling back to memory:`, e)
      this.useMemoryFallback = true
      const raw = this.memoryFallback.get(this.STORAGE_KEYS[key])
      const newData = prepareData(raw)
      this.memoryFallback.set(this.STORAGE_KEYS[key], newData)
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
        AztecAddress.fromStringUnsafe(address),
      ]),
    )
  }
  async getContractAddress(name: ContractName): Promise<AztecAddress | null> {
    const obj = await this.loadMap<string>("ADDRESSES")
    return obj[name] ? AztecAddress.fromStringUnsafe(obj[name]) : null
  }
  async setContractAddress(name: ContractName, address: AztecAddress): Promise<void> {
    const obj = await this.loadMap<string>("ADDRESSES")
    obj[name] = address.toString()
    await this.saveMap("ADDRESSES", obj)
  }
  async clearContractAddressMap(): Promise<void> {
    await this.saveMap("ADDRESSES", {})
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

  //––– Oxide env-registry tuple cache (whole-tuple, atomic) –––
  // The middle tier of the runtime fallback chain (live manifest → cached
  // tuple → registry values): a launch that can't reach the manifest still
  // boots on the last-good tuple. Stored per network, like the address map.
  async getOxideTupleCache(): Promise<CachedOxideTuple | null> {
    const obj = await this.loadMap<CachedOxideTuple>("OXIDE_TUPLE")
    return obj.cache ?? null
  }
  async setOxideTupleCache(cache: CachedOxideTuple): Promise<void> {
    await this.saveMap<CachedOxideTuple>("OXIDE_TUPLE", { cache })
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

    // artifact cache
    this.ensureArtifactCache().delete(name)
  }

  //––– Clear everything for *this* network –––
  async clear(): Promise<void> {
    await this.ensureInitialized()

    try {
      await this.saveMap<string>("ARTIFACT_HASH", {})
      await this.clearContractAddressMap()
      await this.saveMap<CachedOxideTuple>("OXIDE_TUPLE", {})
      this.artifactCache.clear()

      if (this.useMemoryFallback) {
        this.memoryFallback.delete(this.STORAGE_KEYS.VERSION)
      } else {
        await AsyncStorage.removeItem(this.STORAGE_KEYS.VERSION)
      }
    } catch (error) {
      logger.warn("Error clearing storage, falling back to memory:", error)
      this.useMemoryFallback = true
      this.memoryFallback.clear()
      this.artifactCache.clear()
    }
  }

  async clearAll(): Promise<void> {
    await this.ensureInitialized()

    // Keep the constructed active network — the removes below wipe the whole
    // keys, so resetting to a hardcoded network here would only mis-namespace
    // subsequent reads on a non-testnet instance.
    this.artifactCache = new Map()

    if (this.useMemoryFallback) {
      this.memoryFallback.clear()
      return
    }

    try {
      await AsyncStorage.removeItem(this.STORAGE_KEYS.ARTIFACT_HASH)
      await AsyncStorage.removeItem(this.STORAGE_KEYS.ADDRESSES)
      await AsyncStorage.removeItem(this.STORAGE_KEYS.VERSION)
      await AsyncStorage.removeItem(this.STORAGE_KEYS.OXIDE_TUPLE)
    } catch (error) {
      logger.warn("Error clearing all storage, falling back to memory:", error)
      this.useMemoryFallback = true
      this.memoryFallback.clear()
    }
  }
}
