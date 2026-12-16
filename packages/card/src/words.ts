// Plain-words copy and formatting for the card screens: decline reasons, blockers, statuses and money.
import type { BlockerKind, CardStatus, TxnStatus } from "./api.js"

const DECLINE_REASONS: Record<string, string> = {
  restricted: "This card cannot be used right now.",
  card_locked: "The card is locked.",
  shortfall_unpaid: "The card is paused until you repay what you owe.",
  cap_reached: "The purchase is above one of your spending caps.",
  insufficient_funds: "There was not enough money in the card vault.",
  system_decline: "The card system could not check the purchase in time.",
}

/** Says why a purchase was declined, in plain words. An unknown reason gets a neutral sentence. */
export function declineReasonText(reason: string | undefined): string {
  if (!reason) return "The purchase was declined."
  return DECLINE_REASONS[reason] ?? "The purchase was declined."
}

const BLOCKERS: Record<BlockerKind, string> = {
  open_purchase: "Purchase waiting to settle",
  payment_not_final: "Payment not final yet",
  forced_charge_reserve: "Reserve for late charges",
  deposit_not_final: "Deposit not final yet",
  exit_pending: "Withdrawal without zk.money in progress",
}

export function blockerText(kind: BlockerKind): string {
  return BLOCKERS[kind]
}

const TXN_STATUS: Record<TxnStatus, string> = {
  pending: "Pending",
  settled: "Settled",
  declined: "Declined",
  reversed: "Reversed",
  refunded: "Refund",
}

export function txnStatusText(status: TxnStatus): string {
  return TXN_STATUS[status]
}

/** What a lock does and does not stop (B-UFR-13). */
export const LOCK_STOPS = "A lock blocks new purchases."
export const LOCK_DOES_NOT_STOP = [
  "Purchases that the card already approved still settle.",
  "Refunds and credits still reach the vault.",
  "Late charges that the merchant sends still apply to the vault.",
  "You can still add funds and withdraw.",
] as const

export function cardStatusText(status: CardStatus): string {
  switch (status) {
    case "issuing":
      return "Being created"
    case "active":
      return "Active"
    case "locked_user":
      return "Locked by you"
    case "locked_provider":
      return "Locked by the card provider"
    case "blocked":
      return "Blocked by the card provider"
    case "locked_exit":
      return "Locked while a withdrawal without zk.money is in progress"
    case "cancelled":
      return "Cancelled"
  }
}

/** Whether the user can unlock the card. The provider locks and an exit lock are not the user's. */
export function userCanUnlock(status: CardStatus): boolean {
  return status === "locked_user"
}

/** Formats a decimal string of cents as `1,234.50`. */
export function formatCents(cents: string | bigint): string {
  const value = BigInt(cents)
  const negative = value < 0n
  const abs = negative ? -value : value
  const whole = (abs / 100n).toString().replace(/\B(?=(\d{3})+(?!\d))/g, ",")
  const frac = (abs % 100n).toString().padStart(2, "0")
  return `${negative ? "-" : ""}${whole}.${frac}`
}

/** Parses a dollar amount such as `12.5` to cents. Returns undefined for any other text. */
export function parseDollars(text: string): bigint | undefined {
  const m = /^(\d{1,12})(?:\.(\d{1,2}))?$/.exec(text.trim())
  if (!m) return undefined
  return BigInt(m[1]!) * 100n + BigInt((m[2] ?? "").padEnd(2, "0") || "0")
}

/** Units from cents. `unitsPerCent` comes from the program config. */
export function centsToUnits(cents: bigint, unitsPerCent: bigint): bigint {
  return cents * unitsPerCent
}

/** Clock time of a unix second value, as `HH:MM` in UTC. The UI formats it for the user's locale. */
export function utcClock(seconds: string | bigint): string {
  const d = new Date(Number(BigInt(seconds)) * 1000)
  return `${String(d.getUTCHours()).padStart(2, "0")}:${String(d.getUTCMinutes()).padStart(2, "0")}`
}

/** A unix second value as `YYYY-MM-DD HH:MM` in UTC. */
export function utcDateTime(seconds: string | bigint): string {
  const d = new Date(Number(BigInt(seconds)) * 1000)
  return `${d.toISOString().slice(0, 10)} ${utcClock(seconds)}`
}
