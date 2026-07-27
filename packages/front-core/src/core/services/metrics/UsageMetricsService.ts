import { v4 as uuidv4 } from "uuid"
import type { FetchFunction } from "@obsidion/core/types"
import { logger } from "src/utils/logger"

import type { IStorageAdapter } from "../../storages/adapter.js"
import type { AnonymousDeviceIdProvider } from "./AnonymousDeviceId.js"
import { usageMetricsBatchSchema } from "./schema.js"
import {
  METRICS_ENABLED_STORAGE_KEY,
  METRICS_QUEUE_STORAGE_KEY,
  METRICS_SCHEMA_VERSION,
  type IUsageMetricsService,
  type MetricsEnvironment,
  type MetricsPlatform,
  type QueuedMetricsEvent,
  type UsageMetricsBatch,
  type UsageMetricsEvent,
  type UsageMetricsWireEvent,
} from "./types.js"

export const METRICS_MAX_QUEUE_EVENTS = 200
export const METRICS_MAX_BATCH_EVENTS = 50
export const METRICS_EVENT_TTL_MS = 7 * 24 * 60 * 60 * 1000
export const METRICS_FLUSH_DEBOUNCE_MS = 5_000
export const METRICS_RETRY_BASE_MS = 30_000
export const METRICS_RETRY_MAX_MS = 30 * 60 * 1000
export const METRICS_REQUEST_TIMEOUT_MS = 30_000
export const METRICS_SESSION_IDLE_MS = 30 * 60 * 1000

export interface UsageMetricsConfig {
  /** Ingestion URL for the active environment; `null` disables delivery. */
  endpointUrl: string | null
  environment: MetricsEnvironment
  platform: MetricsPlatform
  appVersion: string
  appBuild: string
  /** Major version only (e.g. "18") — deliberately coarse. */
  osMajorVersion: string
}

export interface UsageMetricsDeps {
  storage: IStorageAdapter
  deviceId: AnonymousDeviceIdProvider
  fetchFunction?: FetchFunction
  now?: () => number
  newId?: () => string
}

type FlowKind = "onboarding" | "funding" | "payment"

/**
 * Opt-in anonymous usage metrics. A complete no-op until the user enables the
 * Settings toggle; disabling stops collection immediately and deletes the
 * queue. Delivery is best-effort (bounded queue, batching, expiry, retry with
 * backoff) and can never throw into or block a wallet operation.
 */
export class UsageMetricsService implements IUsageMetricsService {
  private readonly storage: IStorageAdapter
  private readonly deviceId: AnonymousDeviceIdProvider
  private readonly fetchFn: FetchFunction
  private readonly now: () => number
  private readonly newId: () => string
  private readonly ready: Promise<void>

  private enabled = false
  private queue: QueuedMetricsEvent[] = []
  private persistChain: Promise<void> = Promise.resolve()
  private sessionId: string | null = null
  private lastActivityAt = 0
  private flows = new Map<FlowKind, string>()
  private flushTimer: ReturnType<typeof setTimeout> | null = null
  private inFlight = false
  private retryCount = 0
  private backoffUntil = 0
  private disposed = false

  constructor(private readonly config: UsageMetricsConfig, deps: UsageMetricsDeps) {
    this.storage = deps.storage
    this.deviceId = deps.deviceId
    this.fetchFn = deps.fetchFunction ?? globalThis.fetch?.bind(globalThis)
    this.now = deps.now ?? Date.now
    this.newId = deps.newId ?? uuidv4
    this.ready = this.load()
  }

  private async load(): Promise<void> {
    try {
      this.enabled = (await this.storage.getItem(METRICS_ENABLED_STORAGE_KEY)) === "true"
      if (!this.enabled) return
      const raw = await this.storage.getItem(METRICS_QUEUE_STORAGE_KEY)
      if (raw) {
        const parsed: unknown = JSON.parse(raw)
        if (Array.isArray(parsed)) this.queue = parsed as QueuedMetricsEvent[]
      }
      if (this.queue.length > 0) this.scheduleFlush(METRICS_FLUSH_DEBOUNCE_MS)
    } catch (e) {
      // Malformed persisted state: discard, never throw out of the constructor path.
      this.queue = []
      logger.warn("[metrics] failed to load persisted state", e)
    }
  }

  async isEnabled(): Promise<boolean> {
    await this.ready
    return this.enabled
  }

  async setEnabled(enabled: boolean): Promise<void> {
    await this.ready
    if (enabled === this.enabled) return
    this.enabled = enabled
    await this.storage.setItem(METRICS_ENABLED_STORAGE_KEY, enabled ? "true" : "false")
    if (!enabled) await this.shutdownCollection()
  }

  /** Stop delivery and delete everything queued. The device id is untouched. */
  private async shutdownCollection(): Promise<void> {
    this.cancelFlushTimer()
    this.queue = []
    this.sessionId = null
    this.flows.clear()
    this.retryCount = 0
    this.backoffUntil = 0
    await this.storage.removeItem(METRICS_QUEUE_STORAGE_KEY)
  }

  async resetAnonymousDeviceId(): Promise<void> {
    await this.ready
    await this.deviceId.reset()
    // Old-id data dies with the reset: queued events, session, and flow ids.
    this.cancelFlushTimer()
    this.queue = []
    this.sessionId = null
    this.flows.clear()
    this.retryCount = 0
    this.backoffUntil = 0
    await this.storage.removeItem(METRICS_QUEUE_STORAGE_KEY)
  }

  record(event: UsageMetricsEvent): void {
    void this.recordAsync(event).catch((e) => {
      logger.warn("[metrics] record failed:", event.name, e instanceof Error ? e.message : e)
    })
  }

  private async recordAsync(event: UsageMetricsEvent): Promise<void> {
    await this.ready
    if (!this.enabled || this.disposed) return
    const nowMs = this.now()
    const sessionId = this.ensureSession(nowMs)
    if (event.name !== "app_active") {
      this.enqueue({
        eventId: this.newId(),
        name: event.name,
        props: encodeProps(event),
        occurredAt: nowMs,
        sessionId,
        flowId: this.flowIdFor(event.name),
      })
    }
    this.persistQueue()
    this.scheduleFlush(METRICS_FLUSH_DEBOUNCE_MS)
  }

  /** Rotates the session after idle gaps and emits one `app_active` per session. */
  private ensureSession(nowMs: number): string {
    const idle = nowMs - this.lastActivityAt
    this.lastActivityAt = nowMs
    if (!this.sessionId || idle > METRICS_SESSION_IDLE_MS) {
      this.sessionId = this.newId()
      this.flows.clear()
      this.enqueue({
        eventId: this.newId(),
        name: "app_active",
        props: {},
        occurredAt: nowMs,
        sessionId: this.sessionId,
      })
    }
    return this.sessionId
  }

  private enqueue(envelope: QueuedMetricsEvent): void {
    this.queue.push(envelope)
    if (this.queue.length > METRICS_MAX_QUEUE_EVENTS) {
      this.queue = this.queue.slice(this.queue.length - METRICS_MAX_QUEUE_EVENTS)
    }
  }

  /** Short-lived funnel correlation ids — random, never derived from tx/account data. */
  private flowIdFor(name: UsageMetricsEvent["name"]): string | undefined {
    const begin = (kind: FlowKind) => {
      const id = this.newId()
      this.flows.set(kind, id)
      return id
    }
    const attach = (kind: FlowKind) => this.flows.get(kind)
    const end = (kind: FlowKind) => {
      const id = this.flows.get(kind)
      this.flows.delete(kind)
      return id
    }
    switch (name) {
      case "onboarding_started":
        return begin("onboarding")
      case "onboarding_milestone":
        return attach("onboarding")
      case "account_ready":
        return attach("onboarding")
      case "onboarding_completed":
        return end("onboarding")
      case "funding_started":
        return begin("funding")
      case "funding_route_selected":
      case "funding_instructions_shown":
        return attach("funding")
      case "funding_completed":
        return end("funding")
      case "payment_started":
        return begin("payment")
      case "payment_submitted":
        return attach("payment")
      case "payment_completed":
      case "payment_failed":
      case "payment_cancelled":
        return end("payment")
      default:
        return undefined
    }
  }

  private persistQueue(): void {
    const snapshot = JSON.stringify(this.queue)
    this.persistChain = this.persistChain
      .then(() => this.storage.setItem(METRICS_QUEUE_STORAGE_KEY, snapshot))
      .catch((e) => logger.warn("[metrics] queue persist failed", e))
  }

  notifyAppForeground(): void {
    void this.ready.then(() => {
      if (!this.enabled || this.disposed) return
      this.ensureSession(this.now())
      this.persistQueue()
      this.scheduleFlush(METRICS_FLUSH_DEBOUNCE_MS)
    })
  }

  notifyAppBackground(): void {
    void this.flush()
  }

  async flush(): Promise<void> {
    try {
      await this.ready
      await this.attemptDelivery()
      // Settle pending queue writes so callers observe post-flush state.
      await this.persistChain
    } catch (e) {
      logger.warn("[metrics] flush failed", e instanceof Error ? e.message : e)
    }
  }

  dispose(): void {
    this.disposed = true
    this.cancelFlushTimer()
  }

  private cancelFlushTimer(): void {
    if (this.flushTimer) {
      clearTimeout(this.flushTimer)
      this.flushTimer = null
    }
  }

  private scheduleFlush(delayMs: number): void {
    if (this.disposed || this.flushTimer) return
    this.flushTimer = setTimeout(() => {
      this.flushTimer = null
      void this.flush()
    }, delayMs)
  }

  private pruneExpired(nowMs: number): void {
    const cutoff = nowMs - METRICS_EVENT_TTL_MS
    const kept = this.queue.filter((e) => e.occurredAt >= cutoff)
    if (kept.length !== this.queue.length) {
      this.queue = kept
      this.persistQueue()
    }
  }

  private async attemptDelivery(): Promise<void> {
    if (this.disposed || !this.enabled || this.inFlight) return
    if (!this.config.endpointUrl || !this.fetchFn) return
    const nowMs = this.now()
    this.pruneExpired(nowMs)
    if (this.queue.length === 0) return
    if (nowMs < this.backoffUntil) {
      this.scheduleFlush(this.backoffUntil - nowMs)
      return
    }

    // Fail closed: no readable secure device id, no delivery.
    let deviceId: string
    try {
      deviceId = await this.deviceId.getId()
    } catch {
      logger.warn("[metrics] device id unavailable, delivery skipped")
      return
    }

    const batch = this.queue.slice(0, METRICS_MAX_BATCH_EVENTS)
    const payload: UsageMetricsBatch = {
      schemaVersion: METRICS_SCHEMA_VERSION,
      deviceId,
      platform: this.config.platform,
      osMajorVersion: this.config.osMajorVersion,
      appVersion: this.config.appVersion,
      appBuild: this.config.appBuild,
      environment: this.config.environment,
      events: batch.map(toWireEvent),
    }
    const parsed = usageMetricsBatchSchema.safeParse(payload)
    if (!parsed.success) {
      // Defense in depth — the typed API should make this unreachable. Drop the
      // offending batch rather than retrying it forever.
      logger.warn("[metrics] dropping schema-invalid batch of", batch.length, "events")
      this.ackEvents(batch)
      return
    }

    this.inFlight = true
    let res: Response | null = null
    try {
      const controller = new AbortController()
      const timeout = setTimeout(() => controller.abort(), METRICS_REQUEST_TIMEOUT_MS)
      try {
        res = await this.fetchFn(this.config.endpointUrl, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(parsed.data),
          // Anonymous endpoint: never attach cookies or ambient credentials.
          credentials: "omit",
          signal: controller.signal,
        })
      } finally {
        clearTimeout(timeout)
      }
    } catch {
      res = null // network failure → retryable
    } finally {
      this.inFlight = false
    }

    if (res?.ok) {
      this.retryCount = 0
      this.backoffUntil = 0
      this.ackEvents(batch)
      logger.debug("[metrics] delivered", batch.length, "events")
      if (this.queue.length > 0) this.scheduleFlush(0)
      return
    }

    const status = res?.status
    const retryable = res === null || status === 408 || status === 429 || (status ?? 0) >= 500
    if (retryable) {
      const delay = Math.min(METRICS_RETRY_BASE_MS * 2 ** this.retryCount, METRICS_RETRY_MAX_MS)
      this.retryCount++
      this.backoffUntil = this.now() + delay
      this.scheduleFlush(delay)
      logger.debug("[metrics] delivery deferred, retry in", delay, "ms")
    } else {
      // Permanent rejection: the server will never accept this batch — drop it.
      this.retryCount = 0
      this.backoffUntil = 0
      this.ackEvents(batch)
      logger.warn("[metrics] batch permanently rejected with status", status)
      if (this.queue.length > 0) this.scheduleFlush(0)
    }
  }

  private ackEvents(batch: QueuedMetricsEvent[]): void {
    const acked = new Set(batch.map((e) => e.eventId))
    this.queue = this.queue.filter((e) => !acked.has(e.eventId))
    this.persistQueue()
  }
}

function toWireEvent(e: QueuedMetricsEvent): UsageMetricsWireEvent {
  return {
    eventId: e.eventId,
    name: e.name,
    occurredAt: new Date(e.occurredAt).toISOString(),
    sessionId: e.sessionId,
    ...(e.flowId ? { flowId: e.flowId } : {}),
    props: e.props,
  }
}

// The default-deny property encoder: only literal picks from the typed union,
// never an object spread — nothing outside the allowlist can reach the wire.
function encodeProps(event: UsageMetricsEvent): Record<string, string> {
  switch (event.name) {
    case "onboarding_milestone":
      return { milestone: event.milestone }
    case "funding_route_selected":
    case "funding_instructions_shown":
      return { route: event.route }
    case "payment_failed":
      return { reason: event.reason }
    case "paylink_created":
    case "paylink_opened":
    case "paylink_claimed":
      return { flavor: event.flavor }
    default:
      return {}
  }
}
