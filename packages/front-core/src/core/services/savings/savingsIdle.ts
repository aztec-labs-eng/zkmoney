import type { IStorageAdapter } from "../../storages/adapter"
import { SHARE, savingsPaybackYears } from "./savingsMath"
import type { SavingsDirection, SavingsQuote } from "./types"

const DAY_MS = 24 * 60 * 60 * 1000
/** How long Main must stay above the buffer before the funds over it count as idle. */
export const SAVINGS_IDLE_DWELL_MS = 7 * DAY_MS
/** How long "Not now" hides the suggestion. */
export const SAVINGS_SUGGESTION_SNOOZE_MS = 7 * DAY_MS
/** No suggestion for idle funds that take longer than this to earn back the moves in and out. */
export const SAVINGS_SUGGESTION_MAX_BREAK_EVEN_YEARS = 1

/** What this device has seen of Main above the buffer. Amounts are DAI base units as strings. */
export interface SavingsIdleWatch {
  /** When Main was first seen above the buffer; absent while it is at or below it. */
  aboveSince?: number
  /** The lowest Main balance seen since `aboveSince`. */
  lowest?: string
  /** No suggestion before this. */
  snoozedUntil?: number
}

/** The watch after reading Main at `balance`. Returns `watch` itself when nothing changes. */
export function observeMainBalance(
  watch: SavingsIdleWatch,
  balance: bigint,
  buffer: bigint,
  now: number,
): SavingsIdleWatch {
  if (balance <= buffer) {
    if (watch.aboveSince === undefined && watch.lowest === undefined) return watch
    return watch.snoozedUntil === undefined ? {} : { snoozedUntil: watch.snoozedUntil }
  }
  if (watch.aboveSince === undefined || watch.lowest === undefined)
    return { ...watch, aboveSince: now, lowest: String(balance) }
  return balance < BigInt(watch.lowest) ? { ...watch, lowest: String(balance) } : watch
}

/** What stayed above the buffer for the whole dwell; undefined while snoozed or too recent. */
export function idleSavingsAmount(
  watch: SavingsIdleWatch,
  buffer: bigint,
  now: number,
): bigint | undefined {
  if (watch.snoozedUntil !== undefined && now < watch.snoozedUntil) return undefined
  if (watch.aboveSince === undefined || watch.lowest === undefined) return undefined
  if (now - watch.aboveSince < SAVINGS_IDLE_DWELL_MS) return undefined
  const idle = BigInt(watch.lowest) - buffer
  return idle > 0n ? idle : undefined
}

/** A move in and the move back out of what it lands, both priced now. */
export interface SavingsRoundTrip {
  in: SavingsQuote
  out: SavingsQuote
  /** Both moves' deductions, in DAI. */
  fee: bigint
  /** Years for the rate to earn back `fee`; infinite without a rate. */
  breakEvenYears: number
  /** The yearly rate on what leaves Main after both moves' costs, held one year at `apy`. */
  netApy?: number
}

/**
 * Prices moving `amount` into Savings and the shares it lands back out. The move out is priced at
 * today's fees and share price. Break-even solves `net × (1 + apy)^t − out.fee = amount`.
 */
export async function quoteSavingsRoundTrip(
  quote: (direction: SavingsDirection, amount: bigint) => Promise<SavingsQuote>,
  amount: bigint,
  sharePrice: bigint,
  apy: number | undefined,
): Promise<SavingsRoundTrip> {
  const moveIn = await quote("in", amount)
  const moveOut = await quote("out", (moveIn.net * SHARE) / sharePrice)
  const fee = moveIn.fee + moveOut.fee
  const rate = apy ?? 0
  return {
    in: moveIn,
    out: moveOut,
    fee,
    breakEvenYears: savingsPaybackYears(moveIn.net, fee, rate),
    ...(apy === undefined
      ? {}
      : {
          netApy:
            (Number(moveIn.net) * (1 + rate) - Number(moveOut.fee)) / Number(moveIn.value) - 1,
        }),
  }
}

export const KEY_SAVINGS_IDLE_WATCH = "@obsidion/savings/idle-watch"

/** The idle watch in the wallet's database. A missing or malformed entry reads as a fresh watch. */
export class SavingsIdleWatchStorage {
  constructor(private storage: IStorageAdapter) {}

  async load(): Promise<SavingsIdleWatch> {
    const raw = await this.storage.getItem(KEY_SAVINGS_IDLE_WATCH)
    if (raw === null) return {}
    try {
      const parsed: unknown = JSON.parse(raw)
      return parsed && typeof parsed === "object" ? (parsed as SavingsIdleWatch) : {}
    } catch {
      return {}
    }
  }

  save(watch: SavingsIdleWatch): Promise<void> {
    return this.storage.setItem(KEY_SAVINGS_IDLE_WATCH, JSON.stringify(watch))
  }
}
