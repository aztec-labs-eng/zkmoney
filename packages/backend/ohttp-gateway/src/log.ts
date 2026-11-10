import { structuredLogRecord, type LogPrimitive } from "@obsidion/service-runtime/logging"
import type { Outcome } from "./forward.js"

/** One `message/ohttp-req`, as the gateway counts it. Never written on its own. */
export interface GatewayEvent {
  /** The target's name; "none" when the request named no target or did not open. */
  readonly target: string
  readonly outcome: Outcome | Unopened | "internal"
  /** The status the client sees: the sealed one once the request opened, else the outer one. */
  readonly status: number
  readonly requestBytes: number
  readonly responseBytes: number
  readonly latencyMs: number
}

/** Outcomes of a request answered before it opened. */
export type Unopened =
  | "keyRejected"
  | "undecryptable"
  | "unsupportedMedia"
  | "lengthRequired"
  | "overloaded"

export type GatewayLog = (event: GatewayEvent) => void

/** Upper bounds of the latency buckets the percentiles report, in ms. */
export const LATENCY_BUCKETS_MS: readonly number[] = [
  25, 50, 100, 250, 500, 1000, 2500, 5000, 10_000, 30_000, 60_000,
]

const MINUTE = 60_000

interface Totals {
  requests: number
  status: Record<"2xx" | "4xx" | "5xx", number>
  outcomes: Map<string, number>
  requestBytes: number
  responseBytes: number
  latency: number[]
}

/** `n` rounded up to a power of two, at least 1 KiB, so a total does not give one request's size. */
export function bucketBytes(n: number): number {
  return n === 0 ? 0 : Math.max(1024, 2 ** Math.ceil(Math.log2(n)))
}

function percentile(latency: readonly number[], total: number, p: number): number {
  let seen = 0
  for (let i = 0; i < LATENCY_BUCKETS_MS.length; i++) {
    seen += latency[i]!
    if (seen >= p * total) return LATENCY_BUCKETS_MS[i]!
  }
  return LATENCY_BUCKETS_MS[LATENCY_BUCKETS_MS.length - 1]!
}

/**
 * Counts requests per target and writes one line per target for each minute that had traffic,
 * at a random time within the next minute. A line carries counts, bucketed byte totals and
 * bucketed percentiles, never one request's time, size or latency, so it cannot be joined to the
 * relay's records.
 */
export class MinuteLog {
  private window = -1
  private readonly totals = new Map<string, Totals>()
  /** Lines of ended minutes; only the timer, `flush` or `stop` writes them. */
  private readonly pending: string[] = []
  private timer: NodeJS.Timeout | undefined

  constructor(
    private readonly environment: string | undefined,
    private readonly write: (line: string) => void = (line) => console.log(line),
    private readonly now: () => number = Date.now,
    private readonly random: () => number = Math.random,
  ) {}

  readonly record: GatewayLog = (event) => {
    if (this.window >= 0 && this.now() >= this.window + MINUTE) this.close()
    if (this.window < 0) this.window = this.now() - (this.now() % MINUTE)
    let t = this.totals.get(event.target)
    if (!t) {
      t = {
        requests: 0,
        status: { "2xx": 0, "4xx": 0, "5xx": 0 },
        outcomes: new Map(),
        requestBytes: 0,
        responseBytes: 0,
        latency: LATENCY_BUCKETS_MS.map(() => 0),
      }
      this.totals.set(event.target, t)
    }
    t.requests++
    const cls = event.status >= 500 ? "5xx" : event.status >= 400 ? "4xx" : "2xx"
    t.status[cls]++
    t.outcomes.set(event.outcome, (t.outcomes.get(event.outcome) ?? 0) + 1)
    t.requestBytes += event.requestBytes
    t.responseBytes += event.responseBytes
    const bucket = LATENCY_BUCKETS_MS.findIndex((b) => event.latencyMs <= b)
    t.latency[bucket < 0 ? LATENCY_BUCKETS_MS.length - 1 : bucket]!++
  }

  /** Writes the minutes that have ended. */
  flushDue(): void {
    if (this.window >= 0 && this.now() >= this.window + MINUTE) this.close()
    this.writePending()
  }

  /** Writes every minute now, the open one too. */
  flush(): void {
    if (this.window >= 0) this.close()
    this.writePending()
  }

  private writePending(): void {
    for (const line of this.pending.splice(0)) this.write(line)
  }

  private close(): void {
    const timestamp = new Date(this.window)
    for (const [target, t] of this.totals) {
      const fields: Record<string, LogPrimitive> = {
        target,
        requests: t.requests,
        status2xx: t.status["2xx"],
        status4xx: t.status["4xx"],
        status5xx: t.status["5xx"],
        ...Object.fromEntries(t.outcomes),
        requestBytes: bucketBytes(t.requestBytes),
        responseBytes: bucketBytes(t.responseBytes),
        latencyP50Ms: percentile(t.latency, t.requests, 0.5),
        latencyP95Ms: percentile(t.latency, t.requests, 0.95),
      }
      const record = structuredLogRecord(
        {
          ...fields,
          level: "info",
          service: "ohttp-gateway",
          environment: this.environment,
          event: "ohttp.minute",
        },
        () => timestamp,
      )
      this.pending.push(JSON.stringify(record))
    }
    this.totals.clear()
    this.window = -1
  }

  /** Writes each minute at a random time within the minute after it. */
  start(): void {
    const tick = () => {
      this.flushDue()
      const delay = MINUTE - (this.now() % MINUTE) + Math.floor(this.random() * MINUTE)
      this.timer = setTimeout(tick, delay)
      this.timer.unref()
    }
    tick()
  }

  /** Stops the timer and writes every minute. */
  stop(): void {
    clearTimeout(this.timer)
    this.flush()
  }
}
