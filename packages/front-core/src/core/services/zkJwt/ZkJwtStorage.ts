import type { IStorageAdapter } from "../../storages/adapter"
import { EncryptedStorageAdapter } from "../../storages/EncryptedStorageAdapter"
import { logger } from "src/utils/logger"

const KEY_STATE = "@obsidion/zkjwt/state"
const KEY_PROOF_CACHE = "@obsidion/zkjwt/proof-cache"

const MAX_CACHED_PROOFS = 10
export const ZKJWT_EMAIL_HASH_VERSION = 2

export type ZkJwtState = "idle" | "proving" | "cached" | "error"

export interface ZkJwtCacheMetadata {
  hashVersion: number // email/JWT commitment hash version
  iat: number // unix timestamp
  jwkId: string // identifier for the keys used to sign the jwt
  issHash: string // issuer hash from public_inputs[6]
  audHash: string // registry-allowlisted aud_hash that the proof was bound to
  commitment: string // hash of the commitment to the identity
  callerAddress: string // address of the caller
  cachedAt: number // unix timestamp
  provider: "google" | "apple" // provider of the jwt
  email: string // email of the user
}

export interface ProofBundle {
  proof: string[]
  vkey: string[]
  publicInputs: string[]
  metadata: ZkJwtCacheMetadata
}

type ProofCacheMap = Record<string, ProofBundle>

/** Why a lookup found no bundle: nothing under the commitment, or a store this key could not read. */
export type ProofCacheMiss = "missing" | "unreadable"

export type ProofLookup =
  | { bundle: ProofBundle; miss?: undefined }
  | { bundle: null; miss: ProofCacheMiss }

export class ZkJwtStorage {
  private static instance: ZkJwtStorage | null = null

  constructor(private readonly adapter: IStorageAdapter) {
    // Brand check — refuse a plain adapter. The proof cache persists the
    // user's email + Aztec address (see ZkJwtCacheMetadata), so it must be
    // encrypted at rest, matching PendingTxStore/TxRaceStorage.
    if (!EncryptedStorageAdapter.isEncrypted(adapter)) {
      throw new Error(
        "ZkJwtStorage requires an EncryptedStorageAdapter — passing a plain " +
          "IStorageAdapter is rejected because the persisted proof cache " +
          "contains the user's email and Aztec address.",
      )
    }
  }

  /**
   * Process-wide accessor mirroring `PendingTxStore.get`/`TxRaceStorage.get`.
   * Boot (app/_layout.tsx) primes it with the MSK-derived
   * `EncryptedStorageAdapter`; lazily-constructed consumers (e.g.
   * `createZkJwtService` inside a claim screen) call `get()` with no arg.
   * First call must supply an adapter; the brand check runs in the constructor.
   */
  static get(adapter?: IStorageAdapter): ZkJwtStorage {
    if (!ZkJwtStorage.instance) {
      if (!adapter) {
        throw new Error(
          "First call to ZkJwtStorage.get() requires a storage adapter",
        )
      }
      ZkJwtStorage.instance = new ZkJwtStorage(adapter)
    }
    return ZkJwtStorage.instance
  }

  /**
   * Read a key tolerating a decrypt failure. Once the adapter is encrypted,
   * `getItem` runs `crypto.decrypt`, which throws on a value it can't
   * decrypt — a pre-encryption plaintext blob, a rotated MSK, or tampering.
   * On failure we scrub the unreadable key (so a stale/plaintext bundle
   * doesn't linger — this self-heals residual cleartext) and report the miss
   * so a caller can tell it from an empty key. Mirrors PendingTxStore's
   * drop-on-decrypt-failure behavior.
   */
  private async safeRead(key: string): Promise<{ value: string | null; unreadable: boolean }> {
    try {
      return { value: await this.adapter.getItem(key), unreadable: false }
    } catch {
      // The key is a constant name; the value never reaches the log.
      logger.warn("[ZkJwtStorage] Unreadable value scrubbed:", key)
      try {
        await this.adapter.removeItem(key)
      } catch {
        // best-effort scrub; ignore
      }
      return { value: null, unreadable: true }
    }
  }

  async getState(): Promise<ZkJwtState> {
    const { value } = await this.safeRead(KEY_STATE)
    if (value === "proving" || value === "cached" || value === "error") return value
    return "idle"
  }

  async setState(state: ZkJwtState): Promise<void> {
    await this.adapter.setItem(KEY_STATE, state)
  }

  private async readCache(): Promise<{ cache: ProofCacheMap; unreadable: boolean }> {
    const { value, unreadable } = await this.safeRead(KEY_PROOF_CACHE)
    if (unreadable) return { cache: {}, unreadable: true }
    if (!value) return { cache: {}, unreadable: false }
    try {
      return { cache: JSON.parse(value) as ProofCacheMap, unreadable: false }
    } catch {
      logger.warn("[ZkJwtStorage] Proof cache is not valid JSON")
      return { cache: {}, unreadable: true }
    }
  }

  private async loadCache(): Promise<ProofCacheMap> {
    return (await this.readCache()).cache
  }

  private async saveCache(cache: ProofCacheMap): Promise<void> {
    await this.adapter.setItem(KEY_PROOF_CACHE, JSON.stringify(cache))
  }

  async getProof(commitment: string): Promise<ProofBundle | null> {
    return (await this.lookupProof(commitment)).bundle
  }

  /** The bundle under `commitment`, or why there is none. */
  async lookupProof(commitment: string): Promise<ProofLookup> {
    const { cache, unreadable } = await this.readCache()
    const bundle = cache[commitment]
    if (bundle) return { bundle }
    return { bundle: null, miss: unreadable ? "unreadable" : "missing" }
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

  async hasAnyProof(): Promise<boolean> {
    const cache = await this.loadCache()
    return Object.keys(cache).length > 0
  }

  async clearCache(): Promise<void> {
    await this.adapter.removeItem(KEY_PROOF_CACHE)
    await this.adapter.removeItem(KEY_STATE)
  }
}
