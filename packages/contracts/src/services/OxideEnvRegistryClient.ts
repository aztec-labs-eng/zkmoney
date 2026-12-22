import type { FetchFunction, OxideEnvProfile, OxideEnvTuple } from "@obsidion/core/types"

import {
  type ExtractOxideEnvTupleOptions,
  OxideManifestValidationError,
  extractPinnedOxideEnvTuple,
} from "@obsidion/core/oxide"

export { OxideManifestValidationError, extractPinnedOxideEnvTuple }

const DEFAULT_FETCH_TIMEOUT_MS = 15_000

const RETRY_INITIAL_DELAY_MS = 2_000
const RETRY_MAX_DELAY_MS = 60_000
const RETRY_JITTER_RATIO = 0.2

export interface OxideEnvRegistryClientDeps {
  profile: OxideEnvProfile
  fetchFunction?: FetchFunction
  timeoutMs?: number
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

  getCurrentTuple(): OxideEnvTuple | null {
    return this.appliedTuple
  }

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

  private async refresh(): Promise<void> {
    if (this.disposed) return
    const controller = new AbortController()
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
