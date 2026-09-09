/**
 * A per-tenant spend limit, in Gmail's own quota units.
 *
 * Gmail meters per user, not per request, and the calls this service makes cost very differently:
 * one `messages.get` is worth two and a half `history.list` pages. Counting requests would either
 * throttle the cheap path pointlessly or let a full scan blow the budget. Counting units is what
 * makes one tenant's full scan unable to starve the others' incremental ones.
 *
 * Spending is serialised. Two concurrent callers reading the same token count would each believe
 * they could afford it, which is the bug a bucket exists to prevent.
 */

/** Published per-call quota cost. */
export const QUOTA_UNITS = {
  messagesList: 5,
  messagesGet: 5,
  historyList: 2,
  getProfile: 1,
} as const

export interface RateBudgetOptions {
  /** Gmail's per-user ceiling is 250/sec; the default leaves room for the tenant's other clients. */
  unitsPerSecond?: number
  /** How much unspent budget accumulates. Lets an idle tenant start a scan at full speed. */
  burstUnits?: number
  now?: () => number
  sleep?: (ms: number) => Promise<void>
}

const defaultSleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms))

export class RateBudget {
  private readonly unitsPerSecond: number
  private readonly burstUnits: number
  private readonly now: () => number
  private readonly sleep: (ms: number) => Promise<void>

  private tokens: number
  private updatedAt: number
  private penaltyUntil = 0
  /** Serialises spenders; each waits for the previous one's accounting to land. */
  private queue: Promise<unknown> = Promise.resolve()
  private waitedMs = 0

  constructor(options: RateBudgetOptions = {}) {
    this.unitsPerSecond = options.unitsPerSecond ?? 200
    this.burstUnits = options.burstUnits ?? this.unitsPerSecond
    this.now = options.now ?? Date.now
    this.sleep = options.sleep ?? defaultSleep
    this.tokens = this.burstUnits
    this.updatedAt = this.now()
  }

  /** Total time this budget has held callers back. The signal that a tenant needs more headroom. */
  get throttledMs(): number {
    return this.waitedMs
  }

  /**
   * `ceiling` is the burst, raised to whatever is being spent. A bucket capped below a single call's
   * cost could never fill enough to pay for it, and every spend would drive the balance further
   * negative instead of waiting a fixed price.
   */
  private refill(ceiling: number): void {
    const at = this.now()
    const elapsed = Math.max(0, at - this.updatedAt)
    this.tokens = Math.min(ceiling, this.tokens + (elapsed / 1000) * this.unitsPerSecond)
    this.updatedAt = at
  }

  /**
   * A 429 is the server's verdict on the whole tenant, so it stalls every call rather than only
   * the one that tripped it. Refilling through the penalty instead of holding the bucket empty
   * keeps a long penalty from being followed by a burst that trips the next one.
   */
  penalise(ms: number): void {
    this.penaltyUntil = Math.max(this.penaltyUntil, this.now() + ms)
  }

  async spend(units: number): Promise<void> {
    const turn = this.queue.then(async () => {
      const penaltyWait = Math.max(0, this.penaltyUntil - this.now())
      if (penaltyWait > 0) {
        this.waitedMs += penaltyWait
        await this.sleep(penaltyWait)
      }

      const ceiling = Math.max(this.burstUnits, units)
      this.refill(ceiling)
      if (this.tokens < units) {
        const waitMs = Math.ceil(((units - this.tokens) / this.unitsPerSecond) * 1000)
        this.waitedMs += waitMs
        await this.sleep(waitMs)
        this.refill(ceiling)
      }
      // Debited even if the refill fell a hair short: the deficit is repaid by the next wait, and
      // a retry loop here would spin when the clock is coarse.
      this.tokens -= units
    })
    // Swallowed on the shared chain so one caller's failure does not reject every later spender.
    this.queue = turn.catch(() => undefined)
    return turn
  }
}
