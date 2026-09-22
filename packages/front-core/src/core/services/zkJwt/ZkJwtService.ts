import { generateZkJwtProof } from "./generateZkJwtProof"
import { ZKJWT_PUBLIC_INPUT_COUNT } from "@obsidion/core/constants"
import type { JwtProvider } from "@obsidion/sdk"

import type { IZkJwtProver } from "./IZkJwtProver"
import type { IZkJwtRegistryCheck } from "./IZkJwtRegistryCheck"
import {
  ZkJwtStorage,
  ZKJWT_EMAIL_HASH_VERSION,
  type ZkJwtState,
  type ZkJwtCacheMetadata,
  type ProofBundle,
} from "./ZkJwtStorage"
import { logger } from "src/utils/logger"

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
  registry?: IZkJwtRegistryCheck
}

/**
 * Outcome of a cache lookup. Only `hit` carries a proof; no miss says anything about which
 * account signed in.
 */
export type ZkProofLookup =
  | { status: "hit"; proof: CachedZkProof }
  /** Nothing cached under this commitment. */
  | { status: "missing" }
  /** The store could not be read or decrypted; the unreadable entry was scrubbed. */
  | { status: "unreadable" }
  /** Cached for another claiming address; retained for that caller. */
  | { status: "other-caller" }
  /** Failed a durable check and was evicted. */
  | { status: "invalid"; reason: string }
  /** The registry pre-check failed transiently; retained for a later retry. */
  | { status: "unverifiable" }

type BundleVerdict =
  | { kind: "valid" }
  | { kind: "invalid"; reason: string }
  | { kind: "unverifiable" }

const toError = (error: unknown): Error =>
  error instanceof Error ? error : new Error(String(error))

/** The claim-path shape of a bundle (`public_inputs` as the contract call names them). */
export function toCachedZkProof(bundle: ProofBundle): CachedZkProof {
  return {
    vkey: bundle.vkey,
    proof: bundle.proof,
    public_inputs: bundle.publicInputs,
    email: bundle.metadata.email ?? "",
    provider: bundle.metadata.provider,
  }
}

export class ZkJwtService {
  private readonly prover: IZkJwtProver
  private readonly storage: ZkJwtStorage
  private readonly registry: IZkJwtRegistryCheck | undefined

  private _state: ZkJwtState = "idle"
  private _currentProgress: ZkJwtProgress | null = null
  private provingPromise: Promise<void> | null = null

  constructor(deps: ZkJwtServiceDeps) {
    this.prover = deps.prover
    this.storage = deps.storage
    this.registry = deps.registry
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
      logger.log("[ZkJwtService] Already proving, skipping")
      return
    }

    this._state = "proving"
    this.provingPromise = this.runProving(jwt, provider, noncePreimage, callerAddress, callbacks)
  }

  /**
   * Generate a proof for `callerAddress` and hand the fresh bundle back, persisting it for later
   * claims on the way. The claim that asked for it never depends on reading it back: a failed
   * cache write is logged and leaves the service without a cached proof, but the bundle still
   * returns. Rejects while another proof is in flight.
   */
  async prove(
    jwt: string,
    provider: JwtProvider,
    noncePreimage: bigint,
    callerAddress: string,
    onProgress?: (progress: ZkJwtProgress) => void,
  ): Promise<ProofBundle> {
    if (this._state === "proving") {
      throw new Error("Another email proof is still being generated — wait for it to finish")
    }
    this._state = "proving"
    const run = (async () => {
      try {
        const { bundle, persistError } = await this.generateAndPersist(
          jwt,
          provider,
          noncePreimage,
          callerAddress,
          onProgress,
        )
        if (persistError) {
          logger.warn(
            "[ZkJwtService] Proof cache write failed; the fresh proof still serves this claim:",
            persistError.message,
          )
          await this.markError()
        }
        return bundle
      } catch (error) {
        await this.markError()
        throw error
      } finally {
        this.provingPromise = null
      }
    })()
    this.provingPromise = run.then(
      () => undefined,
      () => undefined,
    )
    return run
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
    try {
      const { persistError } = await this.generateAndPersist(
        jwt,
        provider,
        noncePreimage,
        callerAddress,
        callbacks?.onProgress,
      )
      if (persistError) throw persistError
      callbacks?.onComplete?.()
    } catch (error) {
      await this.markError()
      const err = toError(error)
      callbacks?.onError?.(err)
      logger.error("[ZkJwtService] Proving failed:", err.message)
    } finally {
      this.provingPromise = null
    }
  }

  /**
   * The prove itself, then the cache write. A persist failure is returned beside the bundle
   * rather than thrown, so each entry point decides whether the proof survives it.
   */
  private async generateAndPersist(
    jwt: string,
    provider: JwtProvider,
    noncePreimage: bigint,
    callerAddress: string,
    onProgress?: (progress: ZkJwtProgress) => void,
  ): Promise<{ bundle: ProofBundle; persistError?: Error }> {
    const emit = (stage: ZkJwtProgress["stage"], detail?: string) => {
      this._currentProgress = { stage, detail }
      onProgress?.({ stage, detail })
    }

    // Crash-recovery marker only (`checkAndRecoverProving`); a store that refuses it must not
    // block the prove.
    await this.storage.setState("proving").catch((error: unknown) => {
      logger.warn("[ZkJwtService] Could not persist the proving marker:", toError(error).message)
    })

    emit("preparing-inputs")
    const bundle = await generateZkJwtProof(
      this.prover,
      jwt,
      provider,
      noncePreimage,
      callerAddress,
      () => emit("proving"),
    )
    emit("caching")
    try {
      await this.storage.saveProofCache(
        bundle.proof,
        bundle.vkey,
        bundle.publicInputs,
        bundle.metadata,
      )
      await this.storage.setState("cached")
    } catch (error) {
      return { bundle, persistError: toError(error) }
    }

    emit("complete")
    this._state = "cached"
    return { bundle }
  }

  /**
   * `error` in memory and, best effort, on disk: the persisted marker must never keep a failure
   * from reaching whoever is waiting on the prove.
   */
  private async markError(): Promise<void> {
    this._state = "error"
    this._currentProgress = null
    try {
      await this.storage.setState("error")
    } catch (error) {
      logger.warn("[ZkJwtService] Could not persist the error state:", toError(error).message)
    }
  }

  /**
   * Load the cached proof for a specific commitment, if still valid for this caller. A miss is
   * classified so a caller can tell "nothing cached" from a store it could not read; an invalid
   * bundle is evicted, an unverifiable one (transient registry RPC error) retained for a retry.
   */
  async lookupCachedZkProof(callerAddress: string, commitment: string): Promise<ZkProofLookup> {
    const found = await this.storage.lookupProof(commitment)
    if (!found.bundle) {
      logger.log("[ZkJwtService] Cache miss:", found.miss)
      return { status: found.miss }
    }
    const bundle = found.bundle
    if (bundle.metadata.callerAddress !== callerAddress) return { status: "other-caller" }
    const verdict = await this.classifyBundle(bundle)
    if (verdict.kind === "invalid") {
      await this.evictProof(bundle.metadata.commitment)
      return { status: "invalid", reason: verdict.reason }
    }
    if (verdict.kind === "unverifiable") return { status: "unverifiable" }
    return { status: "hit", proof: toCachedZkProof(bundle) }
  }

  /** `lookupCachedZkProof` for callers that only need the proof or nothing. */
  async getCachedZkProof(callerAddress: string, commitment: string): Promise<CachedZkProof | null> {
    const lookup = await this.lookupCachedZkProof(callerAddress, commitment)
    return lookup.status === "hit" ? lookup.proof : null
  }

  /**
   * Walk every cached proof and evict any that are durably invalid (missing
   * audHash, iat/TTL expired, or rejected by the OidcKeyRegistry pre-check).
   * Does not consider caller — other callers' bundles remain valid for them.
   * Transient registry failures leave the bundle in place so a flaky RPC
   * does not wipe the cache.
   */
  async pruneExpiredProofs(): Promise<void> {
    const allProofs = await this.storage.listProofs()
    for (const bundle of allProofs) {
      if ((await this.classifyBundle(bundle)).kind === "invalid") {
        await this.evictProof(bundle.metadata.commitment)
      }
    }
  }

  /** Local checks: layout, legacy fields, freshness. Null when they all pass. */
  private durableInvalidity(bundle: ProofBundle): string | null {
    if (bundle.metadata.hashVersion !== ZKJWT_EMAIL_HASH_VERSION) {
      return "stale email/JWT hash version"
    }
    if (bundle.publicInputs.length !== ZKJWT_PUBLIC_INPUT_COUNT) {
      return "stale public input layout"
    }
    if (!bundle.metadata.issHash) return "legacy entry missing issuer hash"
    if (!bundle.metadata.audHash) return "legacy entry missing audHash"
    const now = Date.now()
    if (now - bundle.metadata.iat * 1000 > CACHE_TTL_MS) return "IAT expired"
    if (now - bundle.metadata.cachedAt > CACHE_TTL_MS) return "cache TTL exceeded"
    return null
  }

  /**
   * `valid` — passes every check, safe to hand to the claim path.
   * `invalid` — stale JWK/AUD, expired TTL, or missing required fields; evict.
   * `unverifiable` — registry RPC failed; retain and retry next time.
   */
  private async classifyBundle(bundle: ProofBundle): Promise<BundleVerdict> {
    const local = this.durableInvalidity(bundle)
    if (local) {
      logger.log("[ZkJwtService] Cache invalid:", local)
      return { kind: "invalid", reason: local }
    }

    // Registry pre-check — the two lookups are independent, so run them
    // concurrently to halve tail latency on the happy path. `allSettled`
    // keeps a definitive `false` authoritative even if the other side
    // rejects — so we never mark a durably-invalid bundle as retryable.
    if (this.registry) {
      const [jwkResult, audResult] = await Promise.allSettled([
        this.registry.isValidJwk(bundle.metadata.jwkId, bundle.metadata.issHash),
        this.registry.isAudAllowed(bundle.metadata.audHash),
      ])

      if (jwkResult.status === "fulfilled" && !jwkResult.value) {
        logger.log("[ZkJwtService] Cache invalid: jwk_id no longer allowlisted")
        return { kind: "invalid", reason: "jwk_id no longer allowlisted" }
      }
      if (audResult.status === "fulfilled" && !audResult.value) {
        logger.log("[ZkJwtService] Cache invalid: aud_hash no longer allowlisted")
        return { kind: "invalid", reason: "aud_hash no longer allowlisted" }
      }
      if (jwkResult.status === "rejected" || audResult.status === "rejected") {
        const err =
          jwkResult.status === "rejected"
            ? jwkResult.reason
            : (audResult as PromiseRejectedResult).reason
        logger.warn("[ZkJwtService] Registry pre-check failed (transient); retaining cache:", err)
        return { kind: "unverifiable" }
      }
    }

    return { kind: "valid" }
  }

  private async evictProof(commitment: string): Promise<void> {
    await this.storage.removeProof(commitment)
    // If the cache is now empty, flip the service state so the UI's
    // "cached-claim" shortcut button doesn't linger.
    if (!(await this.storage.hasAnyProof())) {
      await this.storage.setState("idle")
      this._state = "idle"
    }
  }

  /**
   * Check if cached proof passes all invalidation conditions.
   */
  isCacheValid(metadata: ZkJwtCacheMetadata, callerAddress: string, commitment?: string): boolean {
    if (metadata.callerAddress !== callerAddress) {
      logger.log("[ZkJwtService] Cache invalid: caller address changed")
      return false
    }

    if (commitment && metadata.commitment !== commitment) {
      logger.log("[ZkJwtService] Cache invalid: commitment mismatch")
      return false
    }

    if (metadata.hashVersion !== ZKJWT_EMAIL_HASH_VERSION) {
      logger.log("[ZkJwtService] Cache invalid: stale email/JWT hash version")
      return false
    }

    if (!metadata.issHash) {
      logger.log("[ZkJwtService] Cache invalid: legacy entry missing issuer hash")
      return false
    }

    if (!metadata.audHash) {
      logger.log("[ZkJwtService] Cache invalid: legacy entry missing audHash")
      return false
    }

    const iatMs = metadata.iat * 1000
    if (Date.now() - iatMs > CACHE_TTL_MS) {
      logger.log("[ZkJwtService] Cache invalid: IAT expired")
      return false
    }

    if (Date.now() - metadata.cachedAt > CACHE_TTL_MS) {
      logger.log("[ZkJwtService] Cache invalid: cache TTL exceeded")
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
      logger.warn("[ZkJwtService] Detected interrupted proving, clearing state")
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
   * Match a cached proof for a parsed paylink. Returns the proof only when
   * the paylink is a paylinkEmail *and* carries a target commitment.
   * Older paylinks without a commitmentHash fall through to null so the UI
   * takes the OAuth + fresh-proof path.
   */
  async matchProofForPaylink(
    callerAddress: string,
    paylinkType: string,
    commitment?: string,
  ): Promise<CachedZkProof | null> {
    if (paylinkType !== "paylinkEmail") return null
    if (!commitment) return null
    return this.getCachedZkProof(callerAddress, commitment)
  }

  async reset(): Promise<void> {
    this._state = "idle"
    this._currentProgress = null
    this.provingPromise = null
    await this.storage.clearCache()
  }
}
