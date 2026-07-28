import type {
  CachedOxideTuple,
  FetchFunction,
  IContractServiceStorage,
  OxideEnvProfile,
  OxideEnvTuple,
} from "@obsidion/core/types"

// The canonical manifest validator + extractor live in the leaf package
// (@obsidion/core/oxide) so the strict full-tuple consumers — this runtime
// client and the standalone web-faucet — share ONE copy with zero @aztec/*
// weight. Re-exported here for back-compat with consumers that import them from
// this module. The address-registry sync patcher keeps its own deliberately
// LENIENT extractor (addresses only, tolerant of a missing enclaveUrl); a
// parity fixture asserts the two agree on the shared address fields.
import {
  OxideManifestValidationError,
  assertOxideManifestPin,
  assertProdOxideTuple,
  extractOxideEnvTuple,
  resolveOxideEnvProfile,
} from "@obsidion/core/oxide"
import type { ExtractOxideEnvTupleOptions } from "@obsidion/core/oxide"

export {
  OxideManifestValidationError,
  assertOxideManifestPin,
  extractOxideEnvTuple,
  resolveOxideEnvProfile,
}

// OxideEnvRegistryClient — runtime consumer of oxide's hosted env-registry
// manifest (schema v2). Resolves one atomic tuple per fetch: the
// attestation-coupled enclaveUrl ↔ portal ↔ pcr0 triple comes from
// `versions.<pinned>.current` (RemoteTeeSigner.connect verifies the enclave
// against the on-chain portal binding), so those must never be mixed across
// snapshots. Schema-v2 `dev.json` sources token / certManager / nitroValidator
// from a top-level `shared` block (current fallback for staging.json's flat
// layout). Only `current` is read for the attestation triple — `history[]`
// entries point at dead enclaves within hours.
//
// Layering note: a pure HTTP client would normally live in front-core per
// CLAUDE.md's decision tree. It lives here because ContractService (contracts
// layer) consumes the tuple for its read-time address overlay, and front-core
// sits ABOVE contracts. Do not treat this as precedent for other HTTP clients.
//
// Runtime constraints (this file runs on Hermes, Node, and Bun):
//   - global fetch only (injectable for tests, mirroring ContractService)
//   - NO AbortSignal.timeout (missing on Hermes) — manual AbortController
//   - NO process.env reads at module scope

const DEFAULT_FETCH_TIMEOUT_MS = 15_000

// Boot-retry backoff (only runs while NO tuple is available from any tier —
// a cached tuple is a working state and relies on consumer-driven triggers).
const RETRY_INITIAL_DELAY_MS = 2_000
const RETRY_MAX_DELAY_MS = 60_000
const RETRY_JITTER_RATIO = 0.2

export type OxideResolutionSource = "live" | "cache" | null
export type OxideFailureMode = "fetch-failed" | "manifest-incompatible" | null

export interface OxideResolutionState {
  /** Where the currently applied tuple came from; null when no tuple. */
  source: OxideResolutionSource
  /** Most recent refresh failure classification; null after a success. */
  failureMode: OxideFailureMode
  /** Epoch ms of the last successful LIVE fetch (cache hydration keeps the cached value). */
  fetchedAt: number | null
}

function tuplesEqual(a: OxideEnvTuple, b: OxideEnvTuple): boolean {
  const keys = new Set([...Object.keys(a), ...Object.keys(b)]) as Set<keyof OxideEnvTuple>
  for (const key of keys) {
    if (a[key] !== b[key]) return false
  }
  return true
}

export interface OxideEnvRegistryClientDeps {
  profile: OxideEnvProfile
  /** Injectable fetch (tests / RN custom fetch); defaults to global fetch. */
  fetchFunction?: FetchFunction
  /** Storage providing the optional tuple-cache tier; absence = no cache. */
  storage?: IContractServiceStorage
  /** Fetch timeout override (ms). */
  timeoutMs?: number
  /**
   * Mainnet: enforce the strict prod manifest schema + fatal same-sha gitSha on
   * every applied tuple (fresh AND cache), so a wrong/partial manifest fails
   * closed instead of degrading to empty registry rows with real funds. Off
   * (default) keeps the lenient tuple + non-blocking gitSha-drift WARN used on
   * testnet/staging.
   */
  requireProdSchema?: boolean
}

export class OxideEnvRegistryClient {
  private readonly profile: OxideEnvProfile
  private readonly fetchImpl: FetchFunction
  private readonly storage?: IContractServiceStorage
  private readonly timeoutMs: number
  private readonly requireProdSchema: boolean

  private appliedTuple: OxideEnvTuple | null = null
  private appliedTimestampMs: number | null = null
  private source: OxideResolutionSource = null
  private failureMode: OxideFailureMode = null
  private fetchedAt: number | null = null
  /** Last gitSha a deployment-identity drift WARN was emitted for — dedups the
   *  warning so a steady-state poll loop does not spam it (see warnOnGitShaDrift). */
  private lastWarnedGitSha: string | null = null

  private subscribers = new Set<(tuple: OxideEnvTuple) => void>()
  private inFlight: Promise<void> | null = null
  private initPromise: Promise<void> | null = null
  private retryTimer: ReturnType<typeof setTimeout> | null = null
  private activeAbort: AbortController | null = null
  private retryAttempt = 0
  private disposed = false

  constructor(deps: OxideEnvRegistryClientDeps) {
    this.profile = deps.profile
    this.fetchImpl = deps.fetchFunction || globalThis.fetch?.bind(globalThis) || fetch
    this.storage = deps.storage
    this.timeoutMs = deps.timeoutMs ?? DEFAULT_FETCH_TIMEOUT_MS
    this.requireProdSchema = deps.requireProdSchema ?? false
  }

  getProfile(): OxideEnvProfile {
    return this.profile
  }

  /** The currently applied tuple — same frozen reference until the next apply. */
  getCurrentTuple(): OxideEnvTuple | null {
    return this.appliedTuple
  }

  /** Diagnostics only — never wraps the tuple (stable tuple identity matters). */
  getResolutionState(): OxideResolutionState {
    return { source: this.source, failureMode: this.failureMode, fetchedAt: this.fetchedAt }
  }

  /**
   * Listener fires only when a tuple is APPLIED with changed field values —
   * never for failed fetches, identical re-fetches, or discarded stale tuples.
   * Consumers seed initial state from getCurrentTuple(); because a cached
   * tuple can be applied before any subscriber exists, reconciliation logic
   * must also run on the seeded value, not only inside the listener.
   */
  subscribe(listener: (tuple: OxideEnvTuple) => void): () => void {
    this.subscribers.add(listener)
    return () => {
      this.subscribers.delete(listener)
    }
  }

  /**
   * Boot entry point (idempotent): hydrate the cache tier first — a cached
   * tuple becomes visible immediately — then attempt one live refresh; if that
   * fails with NO tuple available from any tier, self-schedule capped-backoff
   * retries until the first success. Construction never fetches; this is the
   * only implicit-retry surface the client owns (consumer-driven triggers —
   * enclave failure, app foreground, relayer interval — call refresh()).
   */
  async initialize(): Promise<void> {
    if (this.initPromise) return this.initPromise
    this.initPromise = (async () => {
      await this.hydrateFromCache()
      await this.refresh()
      if (!this.appliedTuple && !this.disposed) {
        this.scheduleRetry()
      }
    })()
    return this.initPromise
  }

  /**
   * Fetch + validate + monotonically apply the manifest. Single-flight:
   * concurrent calls share one in-flight fetch. Never throws — failures are
   * classified on getResolutionState() and the fallback chain keeps serving
   * the applied tuple (cache) or nothing (callers then use registry values).
   */
  async refresh(): Promise<void> {
    if (this.disposed) return
    if (this.inFlight) return this.inFlight

    this.inFlight = (async () => {
      const controller = new AbortController()
      // Held on the instance so dispose() can cancel an in-flight fetch (R14)
      // — a reset/unmount must not leave a request running for up to the
      // full timeout. Manual timeout — AbortSignal.timeout is unavailable
      // on Hermes.
      this.activeAbort = controller
      const timer = setTimeout(() => controller.abort(), this.timeoutMs)
      try {
        const response = await this.fetchImpl(this.profile.manifestUrl, {
          signal: controller.signal,
        })
        if (!response.ok) {
          throw new Error(`oxide env registry: HTTP ${response.status}`)
        }
        // Signature-verify hook (ULT-308): a no-op today (no profile pins a key),
        // but if a key is pinned it FAILS CLOSED until the signed-manifest
        // pipeline is wired. Runs on the raw response, before we trust the body.
        await this.verifyManifestSignature(response)
        const manifest: unknown = await response.json()
        const { tuple, timestampMs } = extractOxideEnvTuple(
          manifest,
          this.profile.version,
          this.extractOpts(),
        )
        if (this.disposed) return
        this.failureMode = null
        this.applyLive(tuple, timestampMs)
      } catch (error) {
        if (this.disposed) return
        if (error instanceof OxideManifestValidationError) {
          this.failureMode = "manifest-incompatible"
          console.error(
            `[OxideEnvRegistryClient] manifest at ${this.profile.manifestUrl} is incompatible ` +
              `(pinned version "${this.profile.version}") — app update may be required: ${error.message}`,
          )
        } else {
          // A transient fetch failure must not mask a known-incompatible cached
          // manifest: on mainnet the boot brick fires only on "manifest-incompatible"
          // with no applied tuple, so downgrading that to "fetch-failed" here would
          // let a build with a proven-bad pinned manifest boot quietly and retry
          // instead of failing loud. Keep the actionable classification whenever a
          // hard gate is in force — the mainnet prod gate OR the ULT-308 address
          // pin (which just discarded a poisoned cached tuple); otherwise
          // testnet/sandbox failure classification is unchanged.
          const hardGate = this.requireProdSchema || Boolean(this.profile.manifestPin)
          const keepIncompatible =
            hardGate && this.failureMode === "manifest-incompatible" && !this.appliedTuple
          if (!keepIncompatible) {
            this.failureMode = "fetch-failed"
          }
          console.warn(
            `[OxideEnvRegistryClient] manifest fetch failed (${(error as Error)?.message}); ` +
              `serving ${this.appliedTuple ? `${this.source} tuple` : "no tuple (registry fallback)"}`,
          )
        }
      } finally {
        clearTimeout(timer)
        this.activeAbort = null
        this.inFlight = null
      }
    })()
    return this.inFlight
  }

  /**
   * Build the extractor options for this profile. Emits opts when EITHER the
   * mainnet prod gate is on OR the profile carries an in-binary address pin
   * (ULT-308) — the pin must be threaded even on the lenient testnet/staging
   * posture (requireProdSchema false), which is why opts is no longer prod-only.
   * Returns undefined when neither applies (unchanged legacy behavior).
   */
  private extractOpts(): ExtractOxideEnvTupleOptions | undefined {
    const opts: ExtractOxideEnvTupleOptions = {}
    if (this.requireProdSchema) {
      opts.requireProdSchema = true
      opts.expectedGitSha = this.profile.expectedGitSha
    }
    if (this.profile.manifestPin) opts.manifestPin = this.profile.manifestPin
    return Object.keys(opts).length > 0 ? opts : undefined
  }

  /**
   * Signature-verify hook (ULT-308) for a FUTURE signed manifest. Inert today:
   * no profile pins a manifestPublicKey, so this returns immediately and
   * behavior is unchanged. When a key IS pinned it would verify a detached
   * signature (a sibling `.sig` object or an envelope field) against that key
   * and throw OxideManifestValidationError on mismatch.
   *
   * TODO(ULT-308): wire to oxide's signed-manifest pipeline (see Notion "Wallet
   * Config Profiles" — signed registry.json → immutable signed profile
   * snapshots). Coordinate the signature envelope + key with oxide/Randy. Do NOT
   * implement Ed25519 verification against a nonexistent signing pipeline.
   *
   * Until a verifier is wired, a pinned key FAILS CLOSED (throws) rather than
   * silently accepting an unverified manifest.
   */
  private async verifyManifestSignature(_response: Response): Promise<void> {
    const publicKey = this.profile.manifestPublicKey
    if (!publicKey) return
    throw new OxideManifestValidationError(
      `oxide env registry: manifestPublicKey is pinned but no signed-manifest verifier is wired ` +
        `(ULT-308) — failing closed rather than applying an unverified manifest.`,
    )
  }

  /** Cancel timers, subscriptions, AND any in-flight fetch (R14); a late
   *  completion that slips through will not apply/notify. Idempotent. */
  dispose(): void {
    this.disposed = true
    if (this.retryTimer) {
      clearTimeout(this.retryTimer)
      this.retryTimer = null
    }
    this.activeAbort?.abort()
    this.activeAbort = null
    this.subscribers.clear()
  }

  private async hydrateFromCache(): Promise<void> {
    if (!this.storage?.getOxideTupleCache) return
    try {
      const cached = await this.storage.getOxideTupleCache()
      if (!cached || this.disposed || this.appliedTuple) return
      if (cached.manifestVersion !== this.profile.version) {
        console.warn(
          `[OxideEnvRegistryClient] cached tuple is for version "${cached.manifestVersion}", ` +
            `pinned is "${this.profile.version}" — ignoring cache`,
        )
        return
      }
      const timestampMs = Date.parse(cached.tuple.timestamp)
      if (Number.isNaN(timestampMs)) return
      // ULT-308: a cached tuple restored from storage skips the raw-manifest
      // parse, so re-apply the in-binary address pin here too — a poisoned
      // cached tuple (swapped portal/token/l2Token) must not ride the cache path
      // live. Enforced regardless of requireProdSchema (protects testnet).
      if (this.profile.manifestPin) {
        try {
          assertOxideManifestPin(cached.tuple, this.profile.manifestPin)
        } catch (error) {
          this.failureMode = "manifest-incompatible"
          console.error(
            `[OxideEnvRegistryClient] discarding cached tuple — ${(error as Error).message}`,
          )
          return
        }
      }
      // Mainnet: a cached tuple restored from storage skips the raw-manifest
      // parse, so re-apply the same prod gate here — a stale/mismatched cached
      // tuple (wrong gitSha, missing prod field) must not go live warn-only.
      if (this.requireProdSchema) {
        try {
          assertProdOxideTuple(cached.tuple, {
            requireProdSchema: true,
            expectedGitSha: this.profile.expectedGitSha,
          })
        } catch (error) {
          this.failureMode = "manifest-incompatible"
          console.error(
            `[OxideEnvRegistryClient] discarding cached mainnet tuple — ${(error as Error).message}`,
          )
          return
        }
      }
      this.appliedTuple = Object.freeze({ ...cached.tuple })
      this.appliedTimestampMs = timestampMs
      this.source = "cache"
      this.fetchedAt = cached.fetchedAt
      // A cached tuple can already be a rolled cut (boot-against-an-already-
      // rolled-cut) — drift-check it here, not only on a live apply.
      this.warnOnGitShaDrift(this.appliedTuple)
      this.notify(this.appliedTuple)
    } catch (error) {
      console.warn("[OxideEnvRegistryClient] tuple cache read failed:", error)
    }
  }

  private applyLive(tuple: OxideEnvTuple, timestampMs: number): void {
    // Monotonic apply (R13): a tuple older than the applied one is stale-edge
    // noise (CloudFront edges can briefly disagree post-roll) — never applied,
    // so neither mobile roll classification nor the relayer exit policy flaps.
    if (this.appliedTimestampMs !== null && timestampMs < this.appliedTimestampMs) {
      console.warn(
        `[OxideEnvRegistryClient] discarding stale-edge tuple (ts ${tuple.timestamp} < applied ` +
          `${this.appliedTuple?.timestamp}) — gitSha ${tuple.gitSha}`,
      )
      return
    }
    const changed = !this.appliedTuple || !tuplesEqual(this.appliedTuple, tuple)
    const previous = this.appliedTuple
    this.appliedTuple = changed ? tuple : previous
    this.appliedTimestampMs = timestampMs
    this.source = "live"
    this.fetchedAt = Date.now()
    this.cancelRetry()
    void this.persistCache()
    // Drift-check on EVERY apply, not only when `changed`: the
    // boot-against-an-already-rolled-cut case applies a live tuple that equals
    // the cache-hydrated one (changed === false), and it must still warn.
    // warnOnGitShaDrift dedups so a steady-state poll loop stays quiet.
    if (this.appliedTuple) this.warnOnGitShaDrift(this.appliedTuple)
    if (changed && this.appliedTuple) {
      console.log(
        `[OxideEnvRegistryClient] applied tuple for "${this.profile.version}": ` +
          `gitSha=${this.appliedTuple.gitSha} rollupVersion=${this.appliedTuple.rollupVersion} ` +
          `portal=${this.appliedTuple.portal} enclaveUrl=${this.appliedTuple.enclaveUrl}`,
      )
      this.notify(this.appliedTuple)
    }
  }

  /**
   * Deployment-identity drift (origin D6, part i): when the profile pins an
   * expectedGitSha, an APPLIED tuple on a DIFFERENT non-empty gitSha means the
   * running cut has rolled away from the vendored/pinned artifacts. Loud but
   * NON-BLOCKING — the tuple still applies; this only tells the operator to
   * re-pin (vendor/oxide + the profile's expectedGitSha) before trusting a
   * smoke. Called on EVERY apply (live AND cache hydration) so a rolled cut is
   * visible even when the live re-fetch is unchanged, and deduped on the warned
   * gitSha so a steady-state poll loop does not spam. Skipped when the manifest
   * omits gitSha (the parser defaults it to "") so an absent value is a no-op,
   * not a false mismatch; staging carries no expectedGitSha and is silent.
   */
  private warnOnGitShaDrift(tuple: OxideEnvTuple): void {
    const expectedGitSha = this.profile.expectedGitSha
    if (!expectedGitSha || !tuple.gitSha || tuple.gitSha === expectedGitSha) return
    if (tuple.gitSha === this.lastWarnedGitSha) return
    this.lastWarnedGitSha = tuple.gitSha
    console.warn(
      `[OxideEnvRegistryClient] applied gitSha=${tuple.gitSha} != pinned ` +
        `expectedGitSha=${expectedGitSha} — the deployment rolled away from the vendored pin; ` +
        `re-pin vendor/oxide + the profile's expectedGitSha before trusting a smoke (non-blocking).`,
    )
  }

  private async persistCache(): Promise<void> {
    if (!this.storage?.setOxideTupleCache || !this.appliedTuple || this.fetchedAt === null) return
    try {
      const cache: CachedOxideTuple = {
        tuple: this.appliedTuple,
        manifestVersion: this.profile.version,
        fetchedAt: this.fetchedAt,
      }
      await this.storage.setOxideTupleCache(cache)
    } catch (error) {
      console.warn("[OxideEnvRegistryClient] tuple cache write failed:", error)
    }
  }

  private notify(tuple: OxideEnvTuple): void {
    for (const listener of this.subscribers) {
      try {
        listener(tuple)
      } catch (error) {
        console.error("[OxideEnvRegistryClient] subscriber threw:", error)
      }
    }
  }

  private scheduleRetry(): void {
    if (this.disposed || this.retryTimer) return
    const base = Math.min(
      RETRY_INITIAL_DELAY_MS * 2 ** this.retryAttempt,
      RETRY_MAX_DELAY_MS,
    )
    const jitter = base * RETRY_JITTER_RATIO * (Math.random() * 2 - 1)
    const delay = Math.max(0, Math.round(base + jitter))
    this.retryAttempt += 1
    this.retryTimer = setTimeout(() => {
      this.retryTimer = null
      void this.refresh().then(() => {
        if (!this.appliedTuple && !this.disposed) this.scheduleRetry()
      })
    }, delay)
  }

  private cancelRetry(): void {
    if (this.retryTimer) {
      clearTimeout(this.retryTimer)
      this.retryTimer = null
    }
    this.retryAttempt = 0
  }
}
