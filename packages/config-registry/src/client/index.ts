// Consumer for the canonical config registry. One client per endpoint; the
// mobile app, backend services, and the system dashboard all hydrate through
// this. Fetches the mutable pointer document, validates it, enforces identity
// guards (env / chainId / l1Network) and sequence monotonicity (rollback
// protection), and caches via ETag through an injectable store so callers can
// persist across restarts (mobile: keychain-adjacent storage; node: a file).

import {
  parseConfigDocument,
  type ConfigDocument,
  type ConfigProfile,
  type L1NetworkName,
} from "../schema/index.js"

export class ConfigFetchError extends Error {}
/** Expected-identity mismatch — wrong endpoint for this build/deployment. */
export class ConfigGuardError extends Error {}
/** Served document has a lower sequence than one already seen — refused. */
export class ConfigRollbackError extends Error {}

export interface CachedConfig {
  etag: string | null
  document: ConfigDocument
}

/** Injectable persistence for the ETag + last-accepted document. */
export interface ConfigCacheStore {
  load(): Promise<CachedConfig | null> | CachedConfig | null
  save(entry: CachedConfig): Promise<void> | void
}

/** Default store: process-lifetime memory only. */
export class MemoryCacheStore implements ConfigCacheStore {
  private entry: CachedConfig | null = null
  load(): CachedConfig | null {
    return this.entry
  }
  save(entry: CachedConfig): void {
    this.entry = entry
  }
}

export interface ConfigClientOptions {
  /** Pointer-document URL, e.g. `https://config.zk.money/v1/prod.json`. */
  endpointUrl: string
  /** Identity guards; a mismatch throws ConfigGuardError instead of returning a doc. */
  expected?: {
    env?: string
    chainId?: string
    l1Network?: L1NetworkName
  }
  /** Abort the fetch after this many ms so a hung CDN can't stall boot (default 15000). */
  timeoutMs?: number
  /** Injectable fetch for testing; defaults to the global fetch. */
  fetchImpl?: typeof fetch
  /** Persistence for ETag + last-accepted doc; defaults to in-memory. */
  cacheStore?: ConfigCacheStore
}

const DEFAULT_TIMEOUT_MS = 15_000

export class ConfigRegistryClient {
  private readonly endpointUrl: string
  private readonly expected: NonNullable<ConfigClientOptions["expected"]>
  private readonly timeoutMs: number
  private readonly fetchImpl: typeof fetch
  private readonly cacheStore: ConfigCacheStore

  constructor(options: ConfigClientOptions) {
    this.endpointUrl = options.endpointUrl
    this.expected = options.expected ?? {}
    this.timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS
    this.fetchImpl = options.fetchImpl ?? fetch
    this.cacheStore = options.cacheStore ?? new MemoryCacheStore()
  }

  /**
   * Fetch, validate, and guard the live document. Sends If-None-Match when a
   * cached ETag exists; a 304 returns the cached document. Throws on network
   * failure — use load() for the stale-fallback behavior.
   */
  async fetch(): Promise<ConfigDocument> {
    const cached = await this.cacheStore.load()
    const headers: Record<string, string> = { accept: "application/json" }
    if (cached?.etag) headers["if-none-match"] = cached.etag

    const controller = new AbortController()
    const timer = setTimeout(() => controller.abort(), this.timeoutMs)
    let response: Response
    try {
      response = await this.fetchImpl(this.endpointUrl, { headers, signal: controller.signal })
    } catch (err) {
      throw new ConfigFetchError(`config registry fetch failed: ${(err as Error).message}`)
    } finally {
      clearTimeout(timer)
    }

    if (response.status === 304 && cached) return cached.document
    if (!response.ok) {
      throw new ConfigFetchError(`config registry fetch failed: HTTP ${response.status}`)
    }

    const document = parseConfigDocument(await response.json())
    this.guard(document)
    if (cached && document.sequence < cached.document.sequence) {
      throw new ConfigRollbackError(
        `config registry served sequence ${document.sequence} but sequence ` +
          `${cached.document.sequence} was already accepted`,
      )
    }
    await this.cacheStore.save({ etag: response.headers.get("etag"), document })
    return document
  }

  /** fetch(), falling back to the last-accepted cached document on network failure. */
  async load(): Promise<ConfigDocument> {
    try {
      return await this.fetch()
    } catch (err) {
      if (err instanceof ConfigGuardError || err instanceof ConfigRollbackError) throw err
      const cached = await this.cacheStore.load()
      if (cached) return cached.document
      throw err
    }
  }

  private guard(document: ConfigDocument): void {
    const { env, chainId, l1Network } = this.expected
    if (env !== undefined && document.env !== env) {
      throw new ConfigGuardError(`expected env "${env}" but document is "${document.env}"`)
    }
    if (chainId !== undefined && document.l1.chainId !== chainId) {
      throw new ConfigGuardError(
        `expected chainId "${chainId}" but document is "${document.l1.chainId}"`,
      )
    }
    if (l1Network !== undefined && document.l1.network !== l1Network) {
      throw new ConfigGuardError(
        `expected l1Network "${l1Network}" but document is "${document.l1.network}"`,
      )
    }
  }
}

/** Look up a profile by its pinned key; throws with the available keys on miss. */
export function requireProfile(document: ConfigDocument, key: string): ConfigProfile {
  const profile = document.profiles[key]
  if (!profile) {
    throw new ConfigGuardError(
      `profile "${key}" not in config document (has: ${Object.keys(document.profiles).join(", ")})`,
    )
  }
  return profile
}

/** Look up a service endpoint by name; throws with the available names on miss. */
export function requireService(document: ConfigDocument, name: string): string {
  const url = document.services[name]
  if (!url) {
    throw new ConfigGuardError(
      `service "${name}" not in config document (has: ${Object.keys(document.services).join(", ")})`,
    )
  }
  return url
}
