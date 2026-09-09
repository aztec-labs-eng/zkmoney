/**
 * Two limits in front of proving, because they bound different things.
 *
 * The rate limit spaces arrivals per viewer IP. Counts are per process rather than shared in a
 * store: this service holds no database, and a shared budget would be the wrong shape anyway — what
 * runs out on a prover host is CPU on that host, not a quota across the fleet.
 *
 * The concurrency gate is the one that actually protects the machine. A proof over a real invoice
 * body is millions of gates and seconds of CPU, so a handful of simultaneous requests is enough to
 * make every one of them time out. Over the limit the answer is 429 with Retry-After, which is a
 * client backing off rather than a queue growing without bound.
 */

import rateLimit from "express-rate-limit"
import type { Request, RequestHandler } from "express"

import { HttpError } from "../httpError.js"
import type { RateLimitConfig } from "../config.js"

const byIp = (req: Request): string => req.ip || "unknown"

const passThrough: RequestHandler = (_req, _res, next) => next()

export function createProveLimiter(config: RateLimitConfig, disabled = false): RequestHandler {
  if (disabled) return passThrough
  return rateLimit({
    windowMs: config.windowMs,
    max: config.max,
    standardHeaders: true,
    legacyHeaders: false,
    keyGenerator: byIp,
    message: { error: "too many proof requests", reason: "rate_limited" },
  })
}

/** Bounds proofs in flight. `run` is what a handler wraps its work in. */
export class ConcurrencyGate {
  private inFlight = 0

  constructor(private readonly max: number, private readonly retryAfterSec = 30) {}

  get busy(): number {
    return this.inFlight
  }

  /**
   * Run `work` in a slot, answering the caller after `timeoutMs` at the latest.
   *
   * The slot is held until the work itself settles, not until the caller stops waiting. A proof
   * that outran its deadline is still on the CPU the slot exists to ration, so releasing on the
   * timeout would let a queue of abandoned proofs pile up behind a limit that reads as respected.
   */
  async run<T>(work: () => Promise<T>, timeoutMs: number): Promise<T> {
    if (this.inFlight >= this.max) {
      throw new HttpError(429, "the prover is busy", {
        details: { reason: "prover_busy" },
        retryAfterSec: this.retryAfterSec,
      })
    }

    this.inFlight++
    const running = work()
    void running
      .finally(() => {
        this.inFlight--
      })
      .catch(() => {})

    let timer: NodeJS.Timeout | undefined
    try {
      return await Promise.race([
        running,
        new Promise<never>((_, reject) => {
          timer = setTimeout(
            () =>
              reject(
                new HttpError(504, "proving timed out", { details: { reason: "prove_timeout" } }),
              ),
            timeoutMs,
          )
        }),
      ])
    } finally {
      if (timer) clearTimeout(timer)
    }
  }
}
