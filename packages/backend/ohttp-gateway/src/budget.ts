import { DEFAULT_PADDING_BUCKETS, ENCAPSULATED_REQUEST_OVERHEAD } from "@obsidion/ohttp"
import type { Target } from "./config.js"

const MIB = 1024 * 1024

/** Room for the request line and fields beside the content, and for a response's fields. */
export const FIELD_ALLOWANCE = 16 * 1024

/**
 * Copies a request holds at once: the encapsulated body, the plaintext, the decoded content and
 * the upstream body.
 */
export const REQUEST_COPIES = 4

/**
 * Copies a response holds at once at its peak: the upstream body and the padded encoding, plus,
 * while it is sealed, the ciphertext and either WebCrypto's input copy or the sealed answer.
 */
export const RESPONSE_COPIES = 4

/** The size the codec pads `length` to. */
export function padded(length: number): number {
  const largest = DEFAULT_PADDING_BUCKETS[DEFAULT_PADDING_BUCKETS.length - 1]!
  return DEFAULT_PADDING_BUCKETS.find((b) => b >= length) ?? Math.ceil(length / largest) * largest
}

/** The largest `message/ohttp-req` body any target could need; a larger one is refused unread. */
export function maxEncapsulatedRequest(targets: readonly Target[]): number {
  const content = Math.max(...targets.map((t) => t.maxRequestBytes))
  return padded(content + FIELD_ALLOWANCE) + ENCAPSULATED_REQUEST_OVERHEAD
}

/** Memory one admitted request to `target` may hold for its response. */
export function responseCost(target: Target): number {
  return RESPONSE_COPIES * padded(target.maxResponseBytes + FIELD_ALLOWANCE)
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
 * The bytes left for request bodies once every target's full concurrency of responses is
 * reserved. Refuses a `TARGETS` whose responses alone could exceed the budget, or that leaves no
 * room for one request of the largest size.
 */
export function requestBudget(targets: readonly Target[], limits: Limits): number {
  const reserved = targets.reduce((sum, t) => sum + t.concurrency * responseCost(t), 0)
  const left = limits.memoryBudgetBytes - reserved
  if (left < REQUEST_COPIES * maxEncapsulatedRequest(targets)) {
    throw new Error(
      `TARGETS reserves ${reserved} bytes for responses (concurrency × padded maxResponseBytes × ` +
        `${RESPONSE_COPIES}), leaving too little of MEMORY_BUDGET_BYTES for requests`,
    )
  }
  return left
}

/** The process-wide budget of requests and request bytes in flight. */
export class InFlight {
  private count = 0
  private bytes = 0

  constructor(private readonly maxCount: number, private readonly maxBytes: number) {}

  /** A release function, or undefined when the request does not fit now. */
  take(encapsulatedBytes: number): (() => void) | undefined {
    const cost = REQUEST_COPIES * encapsulatedBytes
    if (this.count >= this.maxCount || this.bytes + cost > this.maxBytes) return undefined
    this.count++
    this.bytes += cost
    let released = false
    return () => {
      if (released) return
      released = true
      this.count--
      this.bytes -= cost
    }
  }
}
