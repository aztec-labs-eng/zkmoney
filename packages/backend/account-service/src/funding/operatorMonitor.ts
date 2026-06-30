/**
 * Operator funding monitor (plan §4.4, U7). Polls the two liveness-SPOF balances —
 * the paymaster's EntryPoint deposit and the bundler EOA — and alarms when either
 * falls below a threshold expressed in "ops of remaining headroom" (N ×
 * perOpMaxCost). A drained deposit or an empty bundler EOA silently halts all
 * onboarding, so detection is the point.
 *
 * Auto-topup is OFF by default and stays alarm-only unless explicitly enabled: a
 * leaked Tier-A signer plus auto-topup amplifies the blast radius to
 * `float + dailyTopUpCap`, so topping up is a deliberate, capped opt-in. When on,
 * a below-critical balance is refilled toward `topUpTargetWei`, but never past the
 * per-UTC-day cap — a cap hit pages instead of transferring.
 *
 * Balance reads and transfers are injected so the worker is unit-testable without a
 * live chain; `app.ts` wires the real `getPaymasterDeposit` / `getBalance` /
 * `fundPaymaster` / EOA-transfer implementations.
 */

export type AlarmLevel = "ok" | "warn" | "page" | "critical"

export interface BalanceThresholds {
  warn: bigint
  page: bigint
  critical: bigint
}

/** Turn N×perOpMaxCost multipliers into absolute wei thresholds. */
export function thresholdsFromOps(
  perOpMaxCostWei: bigint,
  ops: { warn: number; page: number; critical: number },
): BalanceThresholds {
  return {
    warn: perOpMaxCostWei * BigInt(ops.warn),
    page: perOpMaxCostWei * BigInt(ops.page),
    critical: perOpMaxCostWei * BigInt(ops.critical),
  }
}

/** The most severe band `balance` has fallen into (thresholds: critical < page < warn). */
export function classify(balance: bigint, t: BalanceThresholds): AlarmLevel {
  if (balance < t.critical) return "critical"
  if (balance < t.page) return "page"
  if (balance < t.warn) return "warn"
  return "ok"
}

export interface MonitoredAccount {
  label: string
  read: () => Promise<bigint>
  /** Present only when auto-topup is wired for this account; refills by `amount` wei. */
  topUp?: (amount: bigint) => Promise<void>
  /** Auto-topup refill target (balance is raised toward this). */
  topUpTargetWei: bigint
}

export interface OperatorMonitorOptions {
  accounts: MonitoredAccount[]
  thresholds: BalanceThresholds
  autoTopUp: boolean
  dailyTopUpCapWei: bigint
  pollIntervalMs: number
  log?: (entry: Record<string, unknown>) => void
  now?: () => number
}

export class OperatorMonitor {
  private timer: ReturnType<typeof setInterval> | null = null
  private spentToday = 0n
  private dayKey = ""
  private readonly log: (entry: Record<string, unknown>) => void
  private readonly now: () => number

  constructor(private readonly opts: OperatorMonitorOptions) {
    this.log = opts.log ?? ((entry) => console.log(JSON.stringify({ scope: "operatorMonitor", ...entry })))
    this.now = opts.now ?? (() => Date.now())
  }

  start(): void {
    if (this.timer) return
    this.timer = setInterval(() => void this.tick(), this.opts.pollIntervalMs)
    this.log({ event: "started", pollIntervalMs: this.opts.pollIntervalMs, autoTopUp: this.opts.autoTopUp })
  }

  stop(): void {
    if (this.timer) clearInterval(this.timer)
    this.timer = null
  }

  /** One poll cycle. A read failure on one account is logged and never aborts the rest. */
  async tick(): Promise<void> {
    for (const account of this.opts.accounts) {
      let balance: bigint
      try {
        balance = await account.read()
      } catch (err) {
        this.log({ level: "error", account: account.label, error: err instanceof Error ? err.message : String(err) })
        continue
      }

      const level = classify(balance, this.opts.thresholds)
      if (level !== "ok") {
        this.log({ level, account: account.label, balance: balance.toString() })
      }
      if (level === "critical") {
        await this.maybeTopUp(account, balance)
      }
    }
  }

  private async maybeTopUp(account: MonitoredAccount, balance: bigint): Promise<void> {
    // Default-off (and accounts without a wired transfer) never move funds.
    if (!this.opts.autoTopUp || !account.topUp) return
    const amount = account.topUpTargetWei - balance
    if (amount <= 0n) return

    this.rollDayIfNeeded()
    if (this.spentToday + amount > this.opts.dailyTopUpCapWei) {
      this.log({ level: "page", account: account.label, reason: "daily top-up cap reached", amount: amount.toString() })
      return
    }

    try {
      await account.topUp(amount)
      this.spentToday += amount
      this.log({ level: "info", account: account.label, action: "topped-up", amount: amount.toString() })
    } catch (err) {
      this.log({ level: "error", account: account.label, action: "top-up-failed", error: err instanceof Error ? err.message : String(err) })
    }
  }

  private rollDayIfNeeded(): void {
    const key = Math.floor(this.now() / 86_400_000).toString()
    if (key !== this.dayKey) {
      this.dayKey = key
      this.spentToday = 0n
    }
  }
}
