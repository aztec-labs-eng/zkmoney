import { ENCAPSULATED_REQUEST_OVERHEAD, paddedLength } from "@obsidion/ohttp"
import type { Target } from "./config.js"

const MIB = 1024 * 1024

/** Room for the request line and fields beside the content, and for a response's fields. */
export const FIELD_ALLOWANCE = 16 * 1024

/** Copies of a request's bytes held at once. */
export const REQUEST_COPIES = 4

/** Copies of a response's bytes held at once, at the peak of sealing. */
export const RESPONSE_COPIES = 4

/**
 * A `message/ohttp-req` body up to this size, the 64 KiB padding bucket, is small: every in-flight
 * slot has room for one. Larger ones share what is left.
 */
export const SMALL_REQUEST = 64 * 1024 + ENCAPSULATED_REQUEST_OVERHEAD

/** The largest `message/ohttp-req` body any target could need; a larger one is refused unread. */
export function maxEncapsulatedRequest(targets: readonly Target[]): number {
  const content = Math.max(...targets.map((t) => t.maxRequestBytes))
  return paddedLength(content + FIELD_ALLOWANCE) + ENCAPSULATED_REQUEST_OVERHEAD
}

/** Memory one admitted request to `target` may hold for its response. */
export function responseCost(target: Target): number {
  return RESPONSE_COPIES * paddedLength(target.maxResponseBytes + FIELD_ALLOWANCE)
}

export interface Limits {
  /** Memory the gateway may hold in request and response bytes. */
  readonly memoryBudgetBytes: number
  /** Requests read, forwarded or answered at once, across targets. */
  readonly maxInFlight: number
  /** Open client connections; the server refuses more. */
  readonly maxConnections: number
}

function positiveInt(env: NodeJS.ProcessEnv, name: string, fallback: number): number {
  const text = env[name]
  if (text === undefined || text === "") return fallback
  if (!/^[1-9][0-9]*$/.test(text)) throw new Error(`${name} must be a positive integer`)
  return Number(text)
}

export function parseLimits(env: NodeJS.ProcessEnv): Limits {
  return {
    memoryBudgetBytes: positiveInt(env, "MEMORY_BUDGET_BYTES", 256 * MIB),
    maxInFlight: positiveInt(env, "MAX_IN_FLIGHT", 256),
    maxConnections: positiveInt(env, "MAX_CONNECTIONS", 1024),
  }
}

/**
 * The bytes large requests share: what is left once every target's full concurrency of responses
 * and a small request per in-flight slot are reserved. Refuses a `TARGETS` that leaves no room for
 * its largest request.
 */
export function largeRequestBudget(targets: readonly Target[], limits: Limits): number {
  const responses = targets.reduce((sum, t) => sum + t.concurrency * responseCost(t), 0)
  const small = limits.maxInFlight * REQUEST_COPIES * SMALL_REQUEST
  const left = limits.memoryBudgetBytes - responses - small
  const largest = maxEncapsulatedRequest(targets)
  if (left < (largest > SMALL_REQUEST ? REQUEST_COPIES * largest : 0)) {
    throw new Error(
      `TARGETS reserves ${responses} bytes for responses (concurrency × padded maxResponseBytes × ` +
        `${RESPONSE_COPIES}) and MAX_IN_FLIGHT ${small} bytes for small requests, leaving too ` +
        `little of MEMORY_BUDGET_BYTES for the largest request`,
    )
  }
  return left
}

/** The process-wide budget of requests in flight, and of the bytes of the large ones. */
export class InFlight {
  private count = 0
  private largeBytes = 0

  constructor(private readonly maxCount: number, private readonly maxLargeBytes: number) {}

  /** A release function, or undefined when the request does not fit now. */
  take(encapsulatedBytes: number): (() => void) | undefined {
    const cost = encapsulatedBytes > SMALL_REQUEST ? REQUEST_COPIES * encapsulatedBytes : 0
    if (this.count >= this.maxCount || this.largeBytes + cost > this.maxLargeBytes) return undefined
    this.count++
    this.largeBytes += cost
    let released = false
    return () => {
      if (released) return
      released = true
      this.count--
      this.largeBytes -= cost
    }
  }
}
