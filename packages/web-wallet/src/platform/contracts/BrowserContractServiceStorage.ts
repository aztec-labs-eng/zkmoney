import type { ContractArtifact } from "@aztec/stdlib/abi"
import { AztecAddress } from "@aztec/stdlib/aztec-address"
import {
  CachedOxideTuple,
  CONTRACT_SERVICE_VERSION,
  ContractName,
  IContractServiceStorage,
  NetworkMap,
  NetworkType,
} from "@obsidion/sdk"

const OXIDE_TUPLE_SLOT = "tuple"

/**
 * `IContractServiceStorage` persisted to `localStorage`, network-scoped so one
 * origin can hold sandbox/testnet/mainnet caches side by side. Reads fail soft
 * (corrupt JSON → empty map) — the ContractService re-fetches from the
 * registry when a cache misses.
 */
export class BrowserContractServiceStorage implements IContractServiceStorage {
  private artifactCache = new Map<NetworkType, Map<ContractName, Promise<ContractArtifact>>>()
  private readonly STORAGE_KEYS = {
    ARTIFACT_HASH: "obsidion_contracts_artifact_hash",
    ADDRESSES: "obsidion_contracts_addresses",
    VERSION: "obsidion_contracts_version",
    OXIDE_TUPLE: "obsidion_contracts_oxide_tuple",
  }

  constructor(private network: NetworkType) {
    this.initialize().catch((error) => {
      console.warn("BrowserContractServiceStorage: init failed:", error)
    })
  }

  private async initialize() {
    const localVersion = await this.getLocalVersion()
    if (!localVersion) {
      await this.setLocalVersion(CONTRACT_SERVICE_VERSION)
    }
  }

  switchNetwork(network: NetworkType) {
    this.network = network
  }

  async getLocalVersion(): Promise<string> {
    return localStorage.getItem(this.STORAGE_KEYS.VERSION) ?? ""
  }

  async setLocalVersion(version: string): Promise<void> {
    localStorage.setItem(this.STORAGE_KEYS.VERSION, version)
  }

  private loadMap<T>(key: keyof typeof this.STORAGE_KEYS): Record<string, T> {
    try {
      const raw = localStorage.getItem(this.STORAGE_KEYS[key])
      if (!raw) return {}
      const all = JSON.parse(raw) as NetworkMap<T>
      return (all[this.network] as Record<string, T>) ?? {}
    } catch (e) {
      console.warn(`BrowserContractServiceStorage: bad ${key} for ${this.network}:`, e)
      return {}
    }
  }

  private saveMap<T>(key: keyof typeof this.STORAGE_KEYS, forThisNetwork: Record<string, T>): void {
    // A corrupt existing blob must not block writes — start fresh so the cache self-heals.
    let all: NetworkMap<T>
    try {
      const raw = localStorage.getItem(this.STORAGE_KEYS[key])
      all = raw ? (JSON.parse(raw) as NetworkMap<T>) : ({} as NetworkMap<T>)
    } catch {
      all = {} as NetworkMap<T>
    }
    all[this.network] = forThisNetwork
    try {
      localStorage.setItem(this.STORAGE_KEYS[key], JSON.stringify(all))
    } catch (e) {
      console.warn(`BrowserContractServiceStorage: save ${key} for ${this.network} failed:`, e)
    }
  }

  private ensureArtifactCache(): Map<ContractName, Promise<ContractArtifact>> {
    let cache = this.artifactCache.get(this.network)
    if (!cache) {
      cache = new Map()
      this.artifactCache.set(this.network, cache)
    }
    return cache
  }

  getArtifactCache(): Map<ContractName, Promise<ContractArtifact>> {
    return this.ensureArtifactCache()
  }

  setArtifactCache(name: ContractName, artifactPromise: Promise<ContractArtifact>): void {
    this.ensureArtifactCache().set(name, artifactPromise)
  }

  async getContractAddressMap(): Promise<Map<ContractName, AztecAddress>> {
    const obj = this.loadMap<string>("ADDRESSES")
    return new Map(
      Object.entries(obj).map(([name, address]) => [
        name as ContractName,
        AztecAddress.fromStringUnsafe(address),
      ]),
    )
  }

  async getContractAddress(name: ContractName): Promise<AztecAddress | null> {
    const obj = this.loadMap<string>("ADDRESSES")
    return obj[name] ? AztecAddress.fromStringUnsafe(obj[name]) : null
  }

  async setContractAddress(name: ContractName, address: AztecAddress): Promise<void> {
    const obj = this.loadMap<string>("ADDRESSES")
    obj[name] = address.toString()
    this.saveMap("ADDRESSES", obj)
  }

  async clearContractAddressMap(): Promise<void> {
    this.saveMap("ADDRESSES", {})
  }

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

  async removeContract(name: ContractName): Promise<void> {
    const addresses = this.loadMap<string>("ADDRESSES")
    delete addresses[name]
    this.saveMap("ADDRESSES", addresses)

    const hashes = this.loadMap<string>("ARTIFACT_HASH")
    delete hashes[name]
    this.saveMap("ARTIFACT_HASH", hashes)

    this.ensureArtifactCache().delete(name)
  }

  async getOxideTupleCache(): Promise<CachedOxideTuple | null> {
    return this.loadMap<CachedOxideTuple>("OXIDE_TUPLE")[OXIDE_TUPLE_SLOT] ?? null
  }

  async setOxideTupleCache(cache: CachedOxideTuple): Promise<void> {
    this.saveMap("OXIDE_TUPLE", { [OXIDE_TUPLE_SLOT]: cache })
  }

  /** Clears everything for the CURRENT network (plus the global version stamp). */
  async clear(): Promise<void> {
    this.saveMap<string>("ARTIFACT_HASH", {})
    this.saveMap<string>("ADDRESSES", {})
    this.saveMap<CachedOxideTuple>("OXIDE_TUPLE", {})
    this.artifactCache.delete(this.network)
    localStorage.removeItem(this.STORAGE_KEYS.VERSION)
  }

  /** Clears every network's persisted cache. */
  async clearAll(): Promise<void> {
    this.artifactCache = new Map()
    for (const key of Object.values(this.STORAGE_KEYS)) {
      localStorage.removeItem(key)
    }
  }
}
