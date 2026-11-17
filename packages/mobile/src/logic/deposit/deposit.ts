import type {
  DepositAddress,
  DepositCoin,
  DepositLimits,
  DepositWatch,
  EngineAmount,
  EngineVerdict,
} from "@obsidion/mobile-engine/protocol"
import type { BadgeTone } from "@obsidion/mobile-ds"
import { exactDollars } from "../amount/amount.ts"
import { fill } from "../fill/fill.ts"
import { clock } from "../time/time.ts"
import { copy } from "./deposit.copy.ts"

/** What the address's status card shows. */
export interface DepositStatus {
  badge: { label: string; tone: BadgeTone }
  title: string
  line: string
  /** The address's last balance read, while a screen watches it. */
  watch?: string
  note?: string
}

/** Built from text: a build that lowers `**` to `Math.pow` breaks on a BigInt. */
const tenTo = (power: number) => BigInt(`1${"0".repeat(power)}`)

/** Settled funds, in the token a deposit settles in: Main's token is a dollar stablecoin. */
const settled = ({ atomic, decimals }: EngineAmount) => exactDollars(atomic, decimals)

/** `1,250.5 USDC`: an amount in the coin's own units, cut to six places with trailing zeros dropped. */
export function coinAmount({ atomic, decimals }: EngineAmount, symbol: string): string {
  const value = BigInt(atomic)
  const whole = String(value / tenTo(decimals)).replace(/\B(?=(\d{3})+(?!\d))/g, ",")
  const part = String(value % tenTo(decimals))
    .padStart(decimals, "0")
    .slice(0, 6)
    .replace(/0+$/, "")
  return `${whole}${part ? `.${part}` : ""} ${symbol}`
}

/** Why the account can't take a deposit now; undefined while it can or the verdict is unread. */
export function closedNote(verdict: EngineVerdict | undefined): string | undefined {
  if (verdict === undefined || verdict === "open") return undefined
  return verdict in copy.closed
    ? copy.closed[verdict as keyof typeof copy.closed]
    : copy.closed.other
}

/** The held address's balance and when it was last read, while the screen watches it. */
export function watchLine(watch: DepositWatch | undefined): string | undefined {
  if (!watch) return undefined
  const held = fill(copy.watch.held, { amount: settled(watch.held) })
  const when = watch.failed
    ? copy.watch.failed
    : watch.readAt === undefined
    ? copy.watch.reading
    : fill(copy.watch.checked, { time: clock(watch.readAt) })
  return `${held} · ${when}`
}

/** The address's status: waiting for funds, funds on their way, or in the balance. */
export function depositStatus(address: DepositAddress, watch?: DepositWatch): DepositStatus {
  if (address.phase === "arrived") {
    const amount = address.arrived ?? address.arriving ?? address.spotted
    return {
      badge: { label: copy.badge.arrived, tone: "paid" },
      title: amount
        ? fill(copy.arrived.title, { amount: settled(amount) })
        : copy.arrived.titleUnread,
      line: copy.arrived.line,
    }
  }
  if (address.phase === "ready") {
    const line = watchLine(watch)
    return {
      badge: { label: copy.badge.awaiting, tone: "request" },
      title: copy.ready.title,
      line: copy.ready.line,
      ...(line && { watch: line }),
    }
  }
  const title = address.spotted
    ? fill(copy.spotted.title, { amount: settled(address.spotted) })
    : copy.spotted.titleUnread
  if (address.problem === "limit")
    return { badge: { label: copy.badge.limit, tone: "failed" }, title, line: copy.spotted.limit }
  const minutes = address.arrivalMinutes
  const arrival =
    minutes === undefined
      ? copy.arrival.few
      : fill(copy.arrival.minutes, { minutes: String(minutes) })
  // Funds wait at an address whose broadcast hasn't landed.
  const publishing = address.broadcast !== undefined && address.broadcast.state !== "landed"
  const note = publishing ? { note: copy.spotted.publishing } : {}
  if (address.problem === "capacity")
    return {
      badge: { label: copy.badge.capacity, tone: "pending" },
      title,
      line: fill(copy.spotted.capacity, { arrival }),
      ...note,
    }
  return {
    badge: { label: copy.badge.arriving, tone: "pending" },
    title,
    line: address.arriving
      ? fill(copy.spotted.arriving, { amount: settled(address.arriving), arrival })
      : fill(copy.spotted.sent, { arrival }),
    ...note,
  }
}

/** The limits card's rows for `coin`: what one deposit may carry, its fee and how long it takes. */
export function limitRows(limits: DepositLimits, coin: DepositCoin): [string, string][] {
  const minutes = limits.arrivalMinutes
  return [
    [copy.limits.minimum, coinAmount(limits.minimum, coin.symbol)],
    [
      copy.limits.now,
      limits.limitNow ? coinAmount(limits.limitNow, coin.symbol) : copy.limits.checking,
    ],
    [copy.limits.fee, limits.fee ? settled(limits.fee) : copy.limits.checking],
    [
      copy.limits.arrival,
      minutes === undefined
        ? copy.limits.arrivalFew
        : fill(copy.limits.arrivalMinutes, { minutes: String(minutes) }),
    ],
  ]
}

/** Why a deposit sent now may wait: capacity that is empty, low or unread. */
export function capacityNote(limits: DepositLimits | undefined): string | undefined {
  const capacity = limits?.capacity
  return capacity === "none" || capacity === "low" || capacity === "unknown"
    ? copy.capacity[capacity]
    : undefined
}

/** What a coin the address swaps becomes on its way to the balance. */
export function swapNote(coin: DepositCoin, coins: readonly DepositCoin[]): string | undefined {
  if (!coin.swapped) return undefined
  const into = coins.find(({ token }) => token === coin.settlesIn)?.symbol
  return into ? fill(copy.swapped, { coin: coin.symbol, into }) : undefined
}
