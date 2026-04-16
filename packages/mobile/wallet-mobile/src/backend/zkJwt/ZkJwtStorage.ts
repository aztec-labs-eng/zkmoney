import type { IStorageAdapter } from "@obsidion/front-core"

const KEY_STATE = "@obsidion/zkjwt/state"
const KEY_PROOF_CACHE = "@obsidion/zkjwt/proof-cache"

const MAX_CACHED_PROOFS = 10

export type ZkJwtState = "idle" | "proving" | "cached" | "error"

export interface ZkJwtCacheMetadata {
  iat: number
  jwkId: string
  commitment: string
  callerAddress: string
  cachedAt: number
  provider: "google" | "apple"
  email: string
}

export interface ProofBundle {
  proof: string[]
  vkey: string[]
  publicInputs: string[]
  metadata: ZkJwtCacheMetadata
}

/** Map of commitment hash → proof bundle */
type ProofCacheMap = Record<string, ProofBundle>

export class ZkJwtStorage {
  private static instance: ZkJwtStorage | null = null
  private storage: IStorageAdapter

  private constructor(storage: IStorageAdapter) {
    this.storage = storage
  }

  static get(storage?: IStorageAdapter): ZkJwtStorage {
    if (!ZkJwtStorage.instance) {
      if (!storage) {
        throw new Error("First call to ZkJwtStorage.get() requires a storage adapter")
      }
      ZkJwtStorage.instance = new ZkJwtStorage(storage)
    }
    return ZkJwtStorage.instance
  }

  // ============================================================================
  // Proving state
  // ============================================================================

  async getState(): Promise<ZkJwtState> {
    const val = await this.storage.getItem(KEY_STATE)
    if (val === "proving" || val === "cached" || val === "error") return val
    return "idle"
  }

  async setState(state: ZkJwtState): Promise<void> {
    await this.storage.setItem(KEY_STATE, state)
  }

  // ============================================================================
  // Multi-proof cache keyed by commitment
  // ============================================================================

  private async loadCache(): Promise<ProofCacheMap> {
    const stored = await this.storage.getItem(KEY_PROOF_CACHE)
    if (!stored) return {}
    try {
      return JSON.parse(stored) as ProofCacheMap
    } catch {
      return {}
    }
  }

  private async saveCache(cache: ProofCacheMap): Promise<void> {
    await this.storage.setItem(KEY_PROOF_CACHE, JSON.stringify(cache))
  }

  async getProof(commitment: string): Promise<ProofBundle | null> {
    const cache = await this.loadCache()
    return cache[commitment] ?? null
  }

  async listProofs(): Promise<ProofBundle[]> {
    const cache = await this.loadCache()
    return Object.values(cache)
  }

  async saveProofCache(
    proofFields: string[],
    vkeyFields: string[],
    publicInputs: string[],
    metadata: ZkJwtCacheMetadata,
  ): Promise<void> {
    const cache = await this.loadCache()

    // Evict oldest if at capacity
    const keys = Object.keys(cache)
    if (keys.length >= MAX_CACHED_PROOFS) {
      let oldestKey = keys[0]!
      let oldestTime = cache[oldestKey]!.metadata.cachedAt
      for (const key of keys) {
        if (cache[key]!.metadata.cachedAt < oldestTime) {
          oldestKey = key
          oldestTime = cache[key]!.metadata.cachedAt
        }
      }
      delete cache[oldestKey]
    }

    cache[metadata.commitment] = {
      proof: proofFields,
      vkey: vkeyFields,
      publicInputs,
      metadata,
    }

    await this.saveCache(cache)
  }

  async removeProof(commitment: string): Promise<void> {
    const cache = await this.loadCache()
    delete cache[commitment]
    await this.saveCache(cache)
  }

  // ============================================================================
  // Cleanup
  // ============================================================================

  async clearCache(): Promise<void> {
    await this.storage.removeItem(KEY_PROOF_CACHE)
    await this.storage.removeItem(KEY_STATE)
  }
}
