/**
 * What the card screens show, as pure functions over values that are already loaded. Amounts arrive in token base
 * units (18 decimals, 1 US cent = 10^16). Time is an argument, never read from the clock.
 */
import copy from "./card.copy"

/** Token base units of one US cent. Equal to `UNITS_PER_CENT` in the sdk. */
export const CENT = 10n ** 16n

/** `$12.34`, rounded half up to the cent. A negative amount shows `-$1.00`. */
export function usd(units: bigint): string {
  const negative = units < 0n
  const abs = negative ? -units : units
  const cents = (abs + CENT / 2n) / CENT
  const text = `$${cents / 100n}.${String(cents % 100n).padStart(2, "0")}`
  return negative ? `-${text}` : text
}

/**
 * A dollar amount the user typed, as token base units. `12`, `12.5` and `12.34` parse. A value with more than two
 * decimals, a sign, a thousands separator or an exponent returns undefined, as does zero.
 */
export function parseUsd(text: string): bigint | undefined {
  const match = /^(\d+)(?:\.(\d{1,2}))?$/.exec(text.trim())
  if (!match) return undefined
  const cents = BigInt(match[1] ?? "0") * 100n + BigInt((match[2] ?? "").padEnd(2, "0") || "0")
  return cents === 0n ? undefined : cents * CENT
}

/**
 * What a failed card call says. A Card System service sends a code: a known code has words here, and any other code
 * keeps the service's own message, so a refusal is never hidden. Any other error shows its message.
 */
export function cardErrorWords(error: unknown): string {
  const code = (error as { code?: unknown } | null)?.code
  const known =
    typeof code === "string" ? (copy.errors as Readonly<Record<string, string>>)[code] : undefined
  if (known) return known
  return error instanceof Error ? error.message : String(error)
}

/** The decline reason of a transaction, in plain words. */
export function declineWords(reason: string | undefined): string {
  if (reason === undefined) return copy.history.declineOther
  const words = (copy.history.declines as Readonly<Record<string, string>>)[reason]
  return words ?? copy.history.declineOther
}

/** `5h 12m`, `2d 3h`, or `now` once `seconds` is zero or less. */
export function duration(seconds: number): string {
  if (seconds <= 0) return copy.duration.now
  const d = Math.floor(seconds / 86_400)
  const h = Math.floor((seconds % 86_400) / 3_600)
  const m = Math.ceil((seconds % 3_600) / 60)
  if (d > 0) return `${d}${copy.duration.days} ${h}${copy.duration.hours}`
  if (h > 0) return `${h}${copy.duration.hours} ${m}${copy.duration.minutes}`
  return `${m}${copy.duration.minutes}`
}

export interface CapsInput {
  perTxn: bigint
  perDay: bigint
  pending?: { perTxn: bigint; perDay: bigint; appliesAt: number }
}

export interface CapsView {
  perTxn: string
  perDay: string
  /** A change that waits: the caps it brings and the time left. Absent once it applies. */
  pending?: { perTxn: string; perDay: string; left: string }
}

/** The caps in force, and the pending change while its time has not come. `now` is Unix seconds. */
export function capsView(caps: CapsInput, now: number): CapsView {
  const waiting = caps.pending && caps.pending.appliesAt > now ? caps.pending : undefined
  const inForce =
    caps.pending && caps.pending.appliesAt <= now
      ? { perTxn: caps.pending.perTxn, perDay: caps.pending.perDay }
      : caps
  return {
    perTxn: usd(inForce.perTxn),
    perDay: usd(inForce.perDay),
    ...(waiting
      ? {
          pending: {
            perTxn: usd(waiting.perTxn),
            perDay: usd(waiting.perDay),
            left: duration(waiting.appliesAt - now),
          },
        }
      : {}),
  }
}

export type ExitView =
  | { state: "none" }
  | { state: "waiting"; amount: string; left: string }
  | { state: "ready"; amount: string; units: bigint }

/** The independent withdrawal's state from the Vault's `exit_amount` and `exit_at` (Unix seconds). */
export function exitView(exit: { amount: bigint; at: bigint }, now: number): ExitView {
  if (exit.amount === 0n) return { state: "none" }
  const left = Number(exit.at) - now
  return left > 0
    ? { state: "waiting", amount: usd(exit.amount), left: duration(left) }
    : { state: "ready", amount: usd(exit.amount), units: exit.amount }
}

/** What the card shows for its status, and whether the user can lock or unlock it. */
export function cardStatusView(card: { status: string; userLocked: boolean; registered: boolean }) {
  const status =
    (copy.details.status as Readonly<Record<string, string>>)[card.status] ?? card.status
  return {
    status,
    // A provider freeze or a cancelled card cannot be locked or unlocked by the user.
    canToggleLock: card.status === "active" || (card.status === "locked" && card.userLocked),
    locked: card.status === "locked" || card.userLocked,
    needsVault: !card.registered && card.status !== "cancelled",
  }
}

export interface HistoryRowView {
  id: string
  title: string
  /** The amount an approval holds. Absent for a decline: the Card System keeps none. */
  amount?: string
  status: string
  /** Plain words for a decline. Absent for other states. */
  reason?: string
  at: number
}

/**
 * The history rows, newest first, from the Card API's decisions and approvals. A decision is one request to the card.
 * An approved one takes its amount and status from its approval. A declined one shows its reason in plain words.
 */
export function historyRows(history: {
  approvals: readonly { provider_txn_id: string; amount: string; status: string }[]
  decisions: readonly {
    provider_txn_id: string
    approved: boolean
    reason: string
    decided_at: number
  }[]
}): HistoryRowView[] {
  const approvals = new Map(history.approvals.map((a) => [a.provider_txn_id, a]))
  const seen = new Set<string>()
  return [...history.decisions]
    .sort((a, b) => b.decided_at - a.decided_at)
    .flatMap((d, i): HistoryRowView[] => {
      // Repeat requests of one payment (increments) show once, at their newest decision.
      if (d.approved && seen.has(d.provider_txn_id)) return []
      seen.add(d.provider_txn_id)
      const id = `${d.provider_txn_id}-${i}`
      if (!d.approved) {
        return [
          {
            id,
            title: copy.history.payment,
            status: copy.history.status.declined,
            reason: declineWords(d.reason),
            at: d.decided_at,
          },
        ]
      }
      const approval = approvals.get(d.provider_txn_id)
      const status = approval
        ? (copy.history.approval as Readonly<Record<string, string>>)[approval.status] ??
          approval.status
        : copy.history.status.pending
      return [
        {
          id,
          title: copy.history.payment,
          ...(approval ? { amount: usd(BigInt(approval.amount)) } : {}),
          status,
          at: d.decided_at,
        },
      ]
    })
}

/** What unpaid card payments the Vault owes: the shortfall of each transaction note, summed. */
export function shortfallOf(
  txns: readonly { debitTotal: bigint; clawback: bigint; settled: bigint }[],
): bigint {
  return txns.reduce((sum, t) => {
    const owed = t.debitTotal + t.clawback - t.settled
    return owed > 0n ? sum + owed : sum
  }, 0n)
}

/**
 * The Vault's caps periods as `capsView` takes them: the period in force at `now` (Unix seconds), and the next one
 * with the time it starts. Undefined when no period holds `now`.
 */
export function capsOfPeriods(
  periods: readonly { txnCap: bigint; dayCap: bigint; from: bigint; until: bigint }[],
  now: number,
): CapsInput | undefined {
  const at = BigInt(now)
  const inForce = periods.find((p) => p.from <= at && at < p.until)
  if (!inForce) return undefined
  const next = periods
    .filter((p) => p.from > at)
    .sort((a, b) => (a.from < b.from ? -1 : 1))
    .at(0)
  return {
    perTxn: inForce.txnCap,
    perDay: inForce.dayCap,
    ...(next
      ? { pending: { perTxn: next.txnCap, perDay: next.dayCap, appliesAt: Number(next.from) } }
      : {}),
  }
}

/** The words of each reason that holds funds. A code with no words keeps its text. */
export function heldRows(reasons: readonly string[]) {
  return reasons.map((reason) => ({
    reason,
    words: (copy.withdraw.held as Readonly<Record<string, string>>)[reason] ?? reason,
  }))
}
