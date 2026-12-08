import type { FetchFunction, OxideEnvProfile, OxideEnvTuple } from "@obsidion/core/types"

// The canonical manifest validator + extractor live in the leaf package
// (@obsidion/core/oxide), which carries zero @aztec/* weight, so strict
// full-tuple consumers can share one copy. Re-exported here for consumers that
// import them from this module.
import {
  type ExtractOxideEnvTupleOptions,
  OxideManifestValidationError,
  extractPinnedOxideEnvTuple,
} from "@obsidion/core/oxide"

export { OxideManifestValidationError, extractPinnedOxideEnvTuple }

// OxideEnvRegistryClient — runtime consumer of oxide's hosted v4 manifest. Resolves one atomic
// tuple per fetch: the entry in `deployments[]` whose `portal` the profile pins. The
// attestation-coupled enclaveUrl ↔ portal ↔ pcr0 triple (FleetSigner.connect verifies the
// enclave against the on-chain portal binding) must never be mixed across snapshots, so the
// tuple is frozen and replaced whole. Other entries on the pinned rollup are migration sources,
// never attestation sources — their enclaves may be dead.
//
// Layering note: a pure HTTP client would normally live in front-core per
// CLAUDE.md's decision tree. It lives here because ContractService (contracts
// layer) consumes the tuple for its read-time address overlay, and front-core
// sits ABOVE contracts. Do not treat this as precedent for other HTTP clients.
//
// Runtime constraints (this file runs in browsers, Node, and Bun):
//   - global fetch only (injectable for tests, mirroring ContractService)
//   - manual AbortController timeout
//   - NO process.env reads at module scope

const DEFAULT_FETCH_TIMEOUT_MS = 15_000

// Boot-retry backoff: runs only while no tuple has been applied.
const RETRY_INITIAL_DELAY_MS = 2_000
const RETRY_MAX_DELAY_MS = 60_000
const RETRY_JITTER_RATIO = 0.2

export interface OxideEnvRegistryClientDeps {
  profile: OxideEnvProfile
  /** Injectable fetch (tests); defaults to global fetch. */
  fetchFunction?: FetchFunction
  /** Fetch timeout override (ms). */
  timeoutMs?: number
  /**
   * The pinned-entry policy the caller derived (`pinnedEntryPolicy`), forwarded unchanged to
   * every extraction: on mainnet the strict prod schema, so a wrong or partial manifest fails
   * closed instead of degrading to empty registry rows with real funds; undefined keeps the
   * lenient tuple. A gitSha drift only warns, under either policy.
   */
  extractOptions?: ExtractOxideEnvTupleOptions
}

export class OxideEnvRegistryClient {
  private readonly profile: OxideEnvProfile
  private readonly fetchImpl: FetchFunction
  private readonly timeoutMs: number
  private readonly extractOptions: ExtractOxideEnvTupleOptions | undefined

  private appliedTuple: OxideEnvTuple | null = null
  private initPromise: Promise<void> | null = null
  private retryTimer: ReturnType<typeof setTimeout> | null = null
  private activeAbort: AbortController | null = null
  private retryAttempt = 0
  private disposed = false

  constructor(deps: OxideEnvRegistryClientDeps) {
    this.profile = deps.profile
    this.fetchImpl = deps.fetchFunction || globalThis.fetch?.bind(globalThis) || fetch
    this.timeoutMs = deps.timeoutMs ?? DEFAULT_FETCH_TIMEOUT_MS
    this.extractOptions = deps.extractOptions
  }

  /** The applied tuple, frozen: the first one a fetch reads. */
  getCurrentTuple(): OxideEnvTuple | null {
    return this.appliedTuple
  }

  /**
   * The only way to start the client (idempotent): one fetch, then capped-backoff retries while
   * no tuple is applied. Construction never fetches.
   */
  async initialize(): Promise<void> {
    if (this.initPromise) return this.initPromise
    this.initPromise = (async () => {
      await this.refresh()
      if (!this.appliedTuple && !this.disposed) {
        this.scheduleRetry()
      }
    })()
    return this.initPromise
  }

  /**
   * Fetches, validates and applies the manifest. Never throws: a failure is logged and leaves no
   * tuple, and callers fall back to the snapshot. `initialize()` and the retry run one at a time.
   */
  private async refresh(): Promise<void> {
    if (this.disposed) return
    const controller = new AbortController()
    // Held on the instance so dispose() can cancel a fetch in flight.
    this.activeAbort = controller
    const timer = setTimeout(() => controller.abort(), this.timeoutMs)
    try {
      const response = await this.fetchImpl(this.profile.manifestUrl, {
        signal: controller.signal,
      })
      if (!response.ok) {
        throw new Error(`oxide env registry: HTTP ${response.status}`)
      }
      const manifest: unknown = await response.json()
      const { tuple } = extractPinnedOxideEnvTuple(manifest, this.profile, this.extractOptions)
      if (this.disposed) return
      this.apply(tuple)
    } catch (error) {
      if (this.disposed) return
      if (error instanceof OxideManifestValidationError) {
        console.error(
          `[OxideEnvRegistryClient] manifest at ${this.profile.manifestUrl} is incompatible ` +
            `(pinned ${this.pinLabel()}) — app update may be required: ${error.message}`,
        )
      } else {
        console.warn(
          `[OxideEnvRegistryClient] manifest fetch failed (${(error as Error)?.message}); ` +
            "serving no tuple",
        )
      }
    } finally {
      clearTimeout(timer)
      this.activeAbort = null
    }
  }

  /** Cancel the retry timer AND any in-flight fetch; a late completion that slips
   *  through will not apply. Idempotent. */
  dispose(): void {
    this.disposed = true
    if (this.retryTimer) {
      clearTimeout(this.retryTimer)
      this.retryTimer = null
    }
    this.activeAbort?.abort()
    this.activeAbort = null
  }

  private pinLabel(): string {
    return `portal ${this.profile.portal}`
  }

  private apply(tuple: OxideEnvTuple): void {
    this.appliedTuple = tuple
    this.warnOnGitShaDrift(tuple)
    console.log(
      `[OxideEnvRegistryClient] applied tuple for ${this.pinLabel()}: ` +
        `gitSha=${tuple.gitSha} rollupVersion=${tuple.rollupVersion} ` +
        `portal=${tuple.portal} enclaveUrl=${tuple.enclaveUrl}`,
    )
  }

  /**
   * Deployment-identity drift (origin D6, part i): when the profile pins an
   * expectedGitSha, an APPLIED tuple on a DIFFERENT non-empty gitSha means the
   * running cut has rolled away from the vendored/pinned artifacts. Loud but
   * NON-BLOCKING — the tuple still applies; this only tells the operator to
   * re-pin (vendor/oxide + the profile's expectedGitSha) before trusting a
   * smoke. Skipped when the manifest
   * omits gitSha (the parser defaults it to "") so an absent value is a no-op,
   * not a false mismatch; staging carries no expectedGitSha and is silent.
   */
  private warnOnGitShaDrift(tuple: OxideEnvTuple): void {
    const expectedGitSha = this.profile.expectedGitSha
    if (!expectedGitSha || !tuple.gitSha || tuple.gitSha === expectedGitSha) return
    console.warn(
      `[OxideEnvRegistryClient] applied gitSha=${tuple.gitSha} != pinned ` +
        `expectedGitSha=${expectedGitSha} — the deployment rolled away from the vendored pin; ` +
        `re-pin vendor/oxide + the profile's expectedGitSha before trusting a smoke (non-blocking).`,
    )
  }

  private scheduleRetry(): void {
    if (this.disposed || this.retryTimer) return
    const base = Math.min(RETRY_INITIAL_DELAY_MS * 2 ** this.retryAttempt, RETRY_MAX_DELAY_MS)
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
}
