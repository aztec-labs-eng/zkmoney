import { prepareJwtFromProvider, PublicKeyRegistry } from "@obsidion/sdk"
import type { JwtProvider } from "@obsidion/sdk"

import type { IZkJwtProver } from "./IZkJwtProver"
import {
  ZkJwtStorage,
  type ZkJwtState,
  type ZkJwtCacheMetadata,
} from "./ZkJwtStorage"

const CACHE_TTL_MS = 7 * 24 * 60 * 60 * 1000 // 1 week

export interface ZkJwtProgress {
  stage: "preparing-inputs" | "proving" | "caching" | "complete"
  detail?: string
}

export interface ZkJwtCallbacks {
  onProgress?: (progress: ZkJwtProgress) => void
  onError?: (error: Error) => void
  onComplete?: () => void
}

export interface CachedZkProof {
  vkey: string[]
  proof: string[]
  public_inputs: string[]
  email: string
  provider: "google" | "apple"
}

export interface ZkJwtServiceDeps {
  prover: IZkJwtProver
  storage: ZkJwtStorage
}

export class ZkJwtService {
  private readonly prover: IZkJwtProver
  private readonly storage: ZkJwtStorage

  private _state: ZkJwtState = "idle"
  private _currentProgress: ZkJwtProgress | null = null
  private provingPromise: Promise<void> | null = null

  constructor(deps: ZkJwtServiceDeps) {
    this.prover = deps.prover
    this.storage = deps.storage
    this.checkState()
  }

  get state(): ZkJwtState {
    return this._state
  }

  get currentProgress(): ZkJwtProgress | null {
    return this._currentProgress
  }

  get isProving(): boolean {
    return this._state === "proving"
  }

  get isCached(): boolean {
    return this._state === "cached"
  }

  private async checkState(): Promise<void> {
    const state = await this.storage.getState()
    if (state === "cached") {
      this._state = "cached"
    }
  }

  /**
   * Start proof generation in the background. Returns immediately.
   * Safe to call multiple times — will not restart if already proving or cached.
   */
  proveInBackground(
    jwt: string,
    provider: JwtProvider,
    noncePreimage: bigint,
    callerAddress: string,
    callbacks?: ZkJwtCallbacks,
  ): void {
    if (this._state === "proving") {
      console.log("[ZkJwtService] Already proving, skipping")
      return
    }

    this._state = "proving"
    this.provingPromise = this.runProving(jwt, provider, noncePreimage, callerAddress, callbacks)
  }

  async waitForProof(): Promise<void> {
    if (this.provingPromise) {
      await this.provingPromise
    }
  }

  private async runProving(
    jwt: string,
    provider: JwtProvider,
    noncePreimage: bigint,
    callerAddress: string,
    callbacks?: ZkJwtCallbacks,
  ): Promise<void> {
    const emit = (stage: ZkJwtProgress["stage"], detail?: string) => {
      this._currentProgress = { stage, detail }
      callbacks?.onProgress?.({ stage, detail })
    }

    try {
      await this.storage.setState("proving")

      emit("preparing-inputs")
      const publicKeyRegistry = new PublicKeyRegistry()
      const { input: jwtInput, jwk_id, email } = await prepareJwtFromProvider(
        jwt,
        noncePreimage,
        publicKeyRegistry,
        provider,
      )

      emit("proving")
      const result = await this.prover.prove(jwtInput, callerAddress)

      emit("caching")
      // public_inputs layout: [caller, email_hash, pre_email_hash, aud_hash, iat, jwk_id]
      const iatHex = result.publicInputs[4]!
      const iat = Number(BigInt(iatHex))

      const metadata: ZkJwtCacheMetadata = {
        iat,
        jwkId: jwk_id,
        commitment: result.publicInputs[2]!,
        callerAddress,
        cachedAt: Date.now(),
        provider,
        email,
      }

      await this.storage.saveProofCache(result.proof, result.vkey, result.publicInputs, metadata)
      await this.storage.setState("cached")

      emit("complete")
      this._state = "cached"
      callbacks?.onComplete?.()
    } catch (error) {
      this._state = "error"
      this._currentProgress = null
      await this.storage.setState("error")

      const err = error instanceof Error ? error : new Error(String(error))
      callbacks?.onError?.(err)
      console.error("[ZkJwtService] Proving failed:", err.message)
    } finally {
      this.provingPromise = null
    }
  }

  /**
   * Load cached proof if valid for the given claim parameters.
   * If commitment is provided, looks up that specific proof.
   * If not, scans all cached proofs for the first valid one (backward compat).
   */
  async getCachedZkProof(
    callerAddress: string,
    commitment?: string,
  ): Promise<CachedZkProof | null> {
    if (commitment) {
      const bundle = await this.storage.getProof(commitment)
      if (!bundle) return null
      if (!this.isCacheValid(bundle.metadata, callerAddress, commitment)) return null
      return this.toCachedZkProof(bundle)
    }

    const allProofs = await this.storage.listProofs()
    for (const bundle of allProofs) {
      if (this.isCacheValid(bundle.metadata, callerAddress)) {
        return this.toCachedZkProof(bundle)
      }
    }
    return null
  }

  private toCachedZkProof(bundle: {
    vkey: string[]
    proof: string[]
    publicInputs: string[]
    metadata: ZkJwtCacheMetadata
  }): CachedZkProof {
    return {
      vkey: bundle.vkey,
      proof: bundle.proof,
      public_inputs: bundle.publicInputs,
      email: bundle.metadata.email ?? "",
      provider: bundle.metadata.provider,
    }
  }

  /**
   * Check if cached proof passes all invalidation conditions.
   */
  isCacheValid(
    metadata: ZkJwtCacheMetadata,
    callerAddress: string,
    commitment?: string,
  ): boolean {
    if (metadata.callerAddress !== callerAddress) {
      console.log("[ZkJwtService] Cache invalid: caller address changed")
      return false
    }

    if (commitment && metadata.commitment !== commitment) {
      console.log("[ZkJwtService] Cache invalid: commitment mismatch")
      return false
    }

    const iatMs = metadata.iat * 1000
    if (Date.now() - iatMs > CACHE_TTL_MS) {
      console.log("[ZkJwtService] Cache invalid: IAT expired")
      return false
    }

    if (Date.now() - metadata.cachedAt > CACHE_TTL_MS) {
      console.log("[ZkJwtService] Cache invalid: cache TTL exceeded")
      return false
    }

    return true
  }

  /**
   * Check for interrupted proving on app startup (crash recovery).
   */
  async checkAndRecoverProving(): Promise<boolean> {
    const state = await this.storage.getState()
    if (state === "proving") {
      console.warn("[ZkJwtService] Detected interrupted proving, clearing state")
      await this.storage.setState("idle")
      this._state = "idle"
      return true
    }
    if (state === "cached") {
      this._state = "cached"
    }
    return false
  }

  /**
   * Match a cached proof for a parsed paylink. Returns the proof if the paylink
   * is a paylinkEmailZk and a valid cached proof exists for the target commitment.
   */
  async matchProofForPaylink(
    callerAddress: string,
    paylinkType: string,
    commitment?: string,
  ): Promise<CachedZkProof | null> {
    if (paylinkType !== "paylinkEmailZk") return null
    return this.getCachedZkProof(callerAddress, commitment)
  }

  async reset(): Promise<void> {
    this._state = "idle"
    this._currentProgress = null
    this.provingPromise = null
    await this.storage.clearCache()
  }
}
