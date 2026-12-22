import { structuredLogRecord } from "@obsidion/service-runtime/logging"

import { posthogDestination } from "./environment.js"

export interface PosthogEvent {
  uuid?: string
  event: string
  distinctId: string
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

export type FetchLike = (
  url: string,
  init: RequestInit,
) => Promise<{
  ok: boolean
  status: number
  json?: () => Promise<unknown>
  text?: () => Promise<string>
}>

export interface PosthogSendOptions {
  historical?: boolean
}

interface Queued {
  event: PosthogEvent
  retried: boolean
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
  private inFlight = 0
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

  capture(event: PosthogEvent): void {
    if (this.queue.length + this.inFlight >= this.config.maxQueue) {
      this.recordDrop(1, "queue_full")
      if (this.queue.length === 0) return
      this.queue.shift()
    }
    this.queue.push({ event, retried: false })
  }

  available(): number {
    return Math.max(0, this.config.maxQueue - this.queue.length - this.inFlight)
  }

  start(): void {
    if (this.timer) return
    this.timer = setInterval(() => void this.flush(), this.config.flushIntervalMs)
    this.timer.unref?.()
  }

  async stop(): Promise<void> {
    if (this.timer) clearInterval(this.timer)
    this.timer = undefined
    this.stopping = true
    await this.activeFlush?.catch(() => {})
    await this.flush()
  }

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
          const unsent = batch.length + this.queue.length
          this.queue.length = 0
          this.recordDrop(unsent, "shutdown_send_failed")
          break
        }
        const retry = batch.filter((q) => !q.retried)
        for (const q of retry) q.retried = true
        this.recordDrop(batch.length - retry.length, "retry_exhausted")
        this.queue.unshift(...retry)
        break
      } finally {
        this.inFlight = 0
      }
    }
  }

  get environment(): PosthogConfig["environment"] {
    return this.config.environment
  }

  private post(
    batch: PosthogEvent[],
    options: PosthogSendOptions & { redirect?: RequestRedirect },
  ) {
    return this.fetchFn(`${this.config.host}/batch/`, {
      method: "POST",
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

  async sendAcknowledged(
    batch: PosthogEvent[],
    options: PosthogSendOptions = {},
  ): Promise<boolean> {
    try {
      const res = await this.post(batch, { ...options, redirect: "error" })
      if (!res.ok) {
        await res.text?.().catch(() => {})
        return false
      }
      return isPosthogAck(await res.json?.().catch(() => null))
    } catch {
      return false
    }
  }
}

export function isPosthogAck(body: unknown): boolean {
  const status = (body as { status?: unknown } | null)?.status
  return status === 1 || status === "Ok"
}

export function createPosthogForwarder(
  env: NodeJS.ProcessEnv = process.env,
): PosthogForwarder | null {
  const config = resolvePosthogConfig(env)
  if (!config) return null
  const forwarder = new PosthogForwarder(config)
  forwarder.start()
  return forwarder
}
