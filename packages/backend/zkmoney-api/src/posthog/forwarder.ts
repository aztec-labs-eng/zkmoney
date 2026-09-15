/**
 * Server-side PostHog forwarder. Postgres stays the source of truth; PostHog is a dual-write fed
 * from this process only — the clients keep taking no third-party trackers. Fire-and-forget by
 * contract: capture() never throws and never blocks a request, a PostHog outage costs at most the
 * buffered copies, and an absent key for the selected environment disables forwarding.
 */

import { structuredLogRecord } from "@obsidion/service-runtime/logging"

import { posthogDestination } from "./environment.js"

export interface PosthogEvent {
  /** Omitted = PostHog generates one. */
  uuid?: string
  event: string
  distinctId: string
  /** ISO-8601. Omitted = PostHog stamps arrival time. */
  timestamp?: string
  properties?: Record<string, unknown>
}

export interface PosthogConfig {
  environment: "staging" | "production"
  apiKey: string
  host: string
  flushIntervalMs: number
  maxBatch: number
  maxQueue: number
}

/** An absent key for the selected environment disables forwarding. */
export function resolvePosthogConfig(env: NodeJS.ProcessEnv = process.env): PosthogConfig | null {
  const destination = posthogDestination(env)
  if (!destination) return null
  return {
    ...destination,
    flushIntervalMs: 5_000,
    maxBatch: 100,
    maxQueue: 10_000,
  }
}

type FetchLike = (
  url: string,
  init: RequestInit,
) => Promise<{
  ok: boolean
  status: number
  json?: () => Promise<unknown>
  text?: () => Promise<string>
}>

export interface PosthogSendOptions {
  /** Ships the batch on PostHog's historical path, for events well past their timestamp. */
  historical?: boolean
}

interface Queued {
  event: PosthogEvent
  retried: boolean
  /** Cursor-tracked (admitted via tryCapture): a durable cursor has already moved past this
   *  entry, so eviction may never reclaim its slot. */
  pinned: boolean
}

export type PosthogDropReason = "queue_full" | "retry_exhausted" | "shutdown_send_failed"
export type PosthogDropReporter = (count: number, reason: PosthogDropReason) => void

function logPosthogDrop(environment: PosthogConfig["environment"]): PosthogDropReporter {
  return (count, reason) => {
    console.error(
      JSON.stringify(
        structuredLogRecord({
          level: "error",
          service: "zkmoney-api",
          environment,
          event: "posthog.forward.dropped",
          count,
          reason,
        }),
      ),
    )
  }
}

export class PosthogForwarder {
  private queue: Queued[] = []
  private timer?: ReturnType<typeof setInterval>
  private activeFlush?: Promise<void>
  private stopping = false
  /** Entries spliced out for an in-flight send — still occupying capacity until it settles,
   *  because a failed batch is re-queued. Counting them keeps available() from over-reporting. */
  private inFlight = 0
  /** Events lost to a full queue, failed retry, or shutdown send — surfaced in logs, never an error. */
  dropped = 0

  constructor(
    private readonly config: PosthogConfig,
    private readonly fetchFn: FetchLike = fetch,
    private readonly reportDrop: PosthogDropReporter = logPosthogDrop(config.environment),
  ) {}

  private recordDrop(count: number, reason: PosthogDropReason): void {
    if (count <= 0) return
    this.dropped += count
    this.reportDrop(count, reason)
  }

  /**
   * Enqueue; at capacity, evicts the oldest UNPINNED entry — pinned (cursor-tracked) entries are
   * never reclaimed, and with only pinned entries queued the new event is dropped instead.
   * Never throws.
   */
  capture(event: PosthogEvent): void {
    if (this.queue.length + this.inFlight >= this.config.maxQueue) {
      const evictable = this.queue.findIndex((q) => !q.pinned)
      this.recordDrop(1, "queue_full")
      if (evictable === -1) return // all pinned: drop the new event, not an admitted one
      this.queue.splice(evictable, 1)
    }
    this.queue.push({ event, retried: false, pinned: false })
  }

  /**
   * Atomic admission for cursor-tracked producers (the paylink job): enqueue only when capacity
   * exists, evicting nothing, and report the verdict — the caller advances its cursor only over
   * accepted entries. Unlike capture(), a full queue rejects the NEW event, and an admitted entry
   * is pinned so later capture() overflow can never evict it either.
   */
  tryCapture(event: PosthogEvent): boolean {
    if (this.queue.length + this.inFlight >= this.config.maxQueue) return false
    this.queue.push({ event, retried: false, pinned: true })
    return true
  }

  /** Free queue slots (in-flight sends included). Bulk producers size their work to this. */
  available(): number {
    return Math.max(0, this.config.maxQueue - this.queue.length - this.inFlight)
  }

  start(): void {
    if (this.timer) return
    this.timer = setInterval(() => void this.flush(), this.config.flushIntervalMs)
    // A pending flush must never hold the process open through shutdown.
    this.timer.unref?.()
  }

  async stop(): Promise<void> {
    if (this.timer) clearInterval(this.timer)
    this.timer = undefined
    this.stopping = true
    // Settle any in-flight flush first, then drain what was enqueued while it ran — otherwise a
    // shutdown arriving mid-fetch would return without sending the tail of the queue.
    await this.activeFlush?.catch(() => {})
    await this.flush()
  }

  /**
   * Drain the queue in batches. One retry per batch (re-queued once); then the copy is dropped.
   * Concurrent callers share the in-flight drain rather than skipping it.
   */
  flush(): Promise<void> {
    this.activeFlush ??= this.drain().finally(() => {
      this.activeFlush = undefined
    })
    return this.activeFlush
  }

  private async drain(): Promise<void> {
    while (this.queue.length > 0) {
      const batch = this.queue.splice(0, this.config.maxBatch)
      this.inFlight = batch.length
      try {
        if (await this.send(batch.map((q) => q.event))) continue
        if (this.stopping) {
          // There is no future timer to consume a re-queued batch. One failed final send is enough
          // to stop attempting the endpoint; account for both that batch and the unsent tail.
          const unsent = batch.length + this.queue.length
          this.queue.length = 0
          this.recordDrop(unsent, "shutdown_send_failed")
          break
        }
        const retry = batch.filter((q) => !q.retried)
        for (const q of retry) q.retried = true
        this.recordDrop(batch.length - retry.length, "retry_exhausted")
        this.queue.unshift(...retry)
        break // back off until the next interval
      } finally {
        this.inFlight = 0
      }
    }
  }

  /** Metrics environment this forwarder writes to; producers log under the same name. */
  get environment(): PosthogConfig["environment"] {
    return this.config.environment
  }

  private post(
    batch: PosthogEvent[],
    options: PosthogSendOptions & { redirect?: RequestRedirect },
  ) {
    return this.fetchFn(`${this.config.host}/batch/`, {
      method: "POST",
      // Bounded: flushes are single-flight (activeFlush), so one hung request would wedge the queue.
      signal: AbortSignal.timeout(10_000),
      ...(options.redirect ? { redirect: options.redirect } : {}),
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        api_key: this.config.apiKey,
        ...(options.historical ? { historical_migration: true } : {}),
        batch: batch.map((e) => ({
          ...(e.uuid ? { uuid: e.uuid } : {}),
          event: e.event,
          distinct_id: e.distinctId,
          ...(e.timestamp ? { timestamp: e.timestamp } : {}),
          properties: {
            ...e.properties,
            metrics_environment: this.config.environment,
            // Anonymous events only: no person profiles, and PostHog must not attach GeoIP —
            // the ingest deliberately stores no IP, and the copy must not be richer. Both
            // person-profile spellings ship: the capture API documents the singular, parts of
            // the ecosystem read the plural.
            $process_person_profile: false,
            $process_person_profiles: false,
            $geoip_disable: true,
          },
        })),
      }),
    })
  }

  private async send(batch: PosthogEvent[]): Promise<boolean> {
    try {
      return (await this.post(batch, {})).ok
    } catch {
      return false
    }
  }

  /**
   * Posts one batch now, outside the queue. True only when PostHog acknowledged it in the reply
   * body; never throws. For producers that must not record a batch PostHog may not have taken.
   */
  async sendAcknowledged(
    batch: PosthogEvent[],
    options: PosthogSendOptions = {},
  ): Promise<boolean> {
    try {
      const res = await this.post(batch, { ...options, redirect: "error" })
      if (!res.ok) {
        // Read the body so the socket returns to the pool instead of being torn down.
        await res.text?.().catch(() => {})
        return false
      }
      return isPosthogAck(await res.json?.().catch(() => null))
    } catch {
      return false
    }
  }
}

/** PostHog's reply body for an accepted batch. */
export function isPosthogAck(body: unknown): boolean {
  const status = (body as { status?: unknown } | null)?.status
  return status === 1 || status === "Ok"
}

/** Forwarder from env, started; null when the API key is absent. */
export function createPosthogForwarder(
  env: NodeJS.ProcessEnv = process.env,
): PosthogForwarder | null {
  const config = resolvePosthogConfig(env)
  if (!config) return null
  const forwarder = new PosthogForwarder(config)
  forwarder.start()
  return forwarder
}
