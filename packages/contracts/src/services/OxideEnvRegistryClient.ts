import { OXIDE_ENV_PROFILES, Network } from "@obsidion/core/constants"
import type {
  CachedOxideTuple,
  FetchFunction,
  IContractServiceStorage,
  OxideEnvProfile,
  OxideEnvTuple,
} from "@obsidion/core/types"

// OxideEnvRegistryClient — runtime consumer of oxide's hosted env-registry
// manifest (schema v2). Fetches `versions.<pinned>.current` as ONE atomic
// tuple: attestation couples enclaveUrl ↔ portal (RemoteTeeSigner.connect
// verifies the enclave against the on-chain portal binding), so fields from
// different snapshots must never be mixed. Only `current` is ever read —
// `history[]` entries point at dead enclaves within hours.
//
// Layering note: a pure HTTP client would normally live in front-core per
// CLAUDE.md's decision tree. It lives here because ContractService (contracts
// layer) consumes the tuple for its read-time address overlay, and front-core
// sits ABOVE contracts. Do not treat this as precedent for other HTTP clients.
//
// The validation below is the canonical copy. The address-registry sync script
// (packages/backend/address-registry/sync-from-oxide.ts) keeps a narrower
// mirrored extractor for its own fail-closed patching — kept separate on
// purpose (importing this package's barrel would drag @aztec/* runtime deps
// into a tsx-run script). A shared fixture asserts the two stay in agreement.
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

// L1 (EVM) addresses are 20 bytes; L2 (Aztec field) addresses are 32 bytes.
const L1_ADDRESS = /^0x[0-9a-fA-F]{40}$/
const L2_ADDRESS = /^0x[0-9a-fA-F]{64}$/

/** Validation failure ⇒ `manifest-incompatible` (vs network `fetch-failed`). */
export class OxideManifestValidationError extends Error {}

/**
 * Resolve which oxide env profile (if any) applies. Single source of truth
 * for the precedence, shared by ContractService and wallet-mobile's release
 * guard so the guard inspects the exact URL the runtime will fetch:
 *
 *   1. `addressRegistryURL === ""` → none, UNCONDITIONALLY. That is the
 *      deploy script's "local registry file is the source of truth" mode —
 *      an overlay there would make getContractAddress report addresses that
 *      aren't in the local registry and the deploy would skip contracts that
 *      aren't actually on-chain.
 *   2. explicit override: a profile forces it; `null` disables.
 *   3. default: `OXIDE_ENV_PROFILES[network]` (sandbox/mainnet have none).
 */
export function resolveOxideEnvProfile(
  network: Network | undefined,
  override: OxideEnvProfile | null | undefined,
  addressRegistryURL: string,
): OxideEnvProfile | null {
  if (addressRegistryURL === "") return null
  if (override === null) return null
  if (override) return override
  if (!network) return null
  return OXIDE_ENV_PROFILES[network] ?? null
}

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

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value)
}

function requirePattern(value: unknown, pattern: RegExp, field: string): string {
  if (typeof value !== "string" || !pattern.test(value)) {
    throw new OxideManifestValidationError(
      `oxide env registry: ${field} is missing or malformed (got ${JSON.stringify(value)})`,
    )
  }
  return value
}

function requireHttpUrl(value: unknown, field: string): string {
  if (typeof value !== "string") {
    throw new OxideManifestValidationError(`oxide env registry: ${field} is not a string`)
  }
  try {
    const { protocol } = new URL(value)
    if (protocol !== "https:" && protocol !== "http:") throw new Error()
  } catch {
    throw new OxideManifestValidationError(
      `oxide env registry: ${field} is not a well-formed http(s) URL (got ${JSON.stringify(value)})`,
    )
  }
  return value
}

function optionalString(value: unknown): string | undefined {
  return typeof value === "string" ? value : undefined
}

/**
 * Validate an env-registry manifest (schema v2) and extract the pinned
 * version's `current` tuple plus its parsed timestamp. Throws
 * `OxideManifestValidationError` on any structural/format problem so callers
 * can classify it as `manifest-incompatible` and fail closed.
 *
 * Strictness is deliberate-but-scoped: the load-bearing fields (the four
 * addresses/URL + timestamp, which drives monotonic apply) are format-checked;
 * informational fields (gitSha, pcr0, rollupVersion) are copied as strings
 * when present so a cosmetic manifest change cannot brick address resolution.
 */
export function extractOxideEnvTuple(
  manifest: unknown,
  version: string,
): { tuple: OxideEnvTuple; timestampMs: number } {
  if (!isRecord(manifest)) {
    throw new OxideManifestValidationError("oxide env registry: manifest is not an object")
  }
  if (manifest.schemaVersion !== "2") {
    throw new OxideManifestValidationError(
      `oxide env registry: unsupported schemaVersion ${JSON.stringify(manifest.schemaVersion)} (expected "2")`,
    )
  }
  if (!isRecord(manifest.versions)) {
    throw new OxideManifestValidationError("oxide env registry: missing versions map")
  }
  const versionBlock = manifest.versions[version]
  if (!isRecord(versionBlock)) {
    throw new OxideManifestValidationError(
      `oxide env registry: no entry for pinned version ${JSON.stringify(version)} — app update may be required`,
    )
  }
  if (!isRecord(versionBlock.current)) {
    throw new OxideManifestValidationError(
      `oxide env registry: versions.${version}.current is missing`,
    )
  }
  const current = versionBlock.current

  const timestamp = requirePattern(current.timestamp, /^\d{4}-\d{2}-\d{2}T/, "timestamp")
  const timestampMs = Date.parse(timestamp)
  if (Number.isNaN(timestampMs)) {
    throw new OxideManifestValidationError(
      `oxide env registry: timestamp is not parseable (got ${JSON.stringify(timestamp)})`,
    )
  }

  const tuple: OxideEnvTuple = {
    version: optionalString(current.version) ?? version,
    gitSha: optionalString(current.gitSha) ?? "",
    timestamp,
    portal: requirePattern(current.portal, L1_ADDRESS, "portal"),
    token: requirePattern(current.token, L1_ADDRESS, "token"),
    l2Token: requirePattern(current.l2Token, L2_ADDRESS, "l2Token"),
    enclaveUrl: requireHttpUrl(current.enclaveUrl, "enclaveUrl"),
    pcr0: optionalString(current.pcr0) ?? "",
    rollupVersion: optionalString(current.rollupVersion) ?? "",
    certManager: optionalString(current.certManager),
    nitroValidator: optionalString(current.nitroValidator),
    frozenNotesRefundVerifier: optionalString(current.frozenNotesRefundVerifier),
    frozenDepositRefundVerifier: optionalString(current.frozenDepositRefundVerifier),
    unprocessedDepositRefundVerifier: optionalString(current.unprocessedDepositRefundVerifier),
    frozenNotesRefundVkSha256: optionalString(current.frozenNotesRefundVkSha256),
    frozenDepositRefundVkSha256: optionalString(current.frozenDepositRefundVkSha256),
  }
  return { tuple: Object.freeze(tuple), timestampMs }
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
}

export class OxideEnvRegistryClient {
  private readonly profile: OxideEnvProfile
  private readonly fetchImpl: FetchFunction
  private readonly storage?: IContractServiceStorage
  private readonly timeoutMs: number

  private appliedTuple: OxideEnvTuple | null = null
  private appliedTimestampMs: number | null = null
  private source: OxideResolutionSource = null
  private failureMode: OxideFailureMode = null
  private fetchedAt: number | null = null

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
        const manifest: unknown = await response.json()
        const { tuple, timestampMs } = extractOxideEnvTuple(manifest, this.profile.version)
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
          this.failureMode = "fetch-failed"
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
      this.appliedTuple = Object.freeze({ ...cached.tuple })
      this.appliedTimestampMs = timestampMs
      this.source = "cache"
      this.fetchedAt = cached.fetchedAt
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
    if (changed && this.appliedTuple) {
      console.log(
        `[OxideEnvRegistryClient] applied tuple for "${this.profile.version}": ` +
          `gitSha=${this.appliedTuple.gitSha} rollupVersion=${this.appliedTuple.rollupVersion} ` +
          `portal=${this.appliedTuple.portal} enclaveUrl=${this.appliedTuple.enclaveUrl}`,
      )
      this.notify(this.appliedTuple)
    }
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
