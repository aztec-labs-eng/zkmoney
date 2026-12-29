import { formatUnits, parseUnits } from "viem"
import {
  requestAmountLabel,
  toCents,
  tokenFigure,
  usd,
  usdAtomicFloor,
  usdBalance,
  usdFigure,
  usdFromCents,
} from "@obsidion/wallet-features/format"
import { DEFAULT_DECIMALS } from "@obsidion/core/constants"
import {
  AMOUNT_MAX_DECIMALS,
  decimalPlaces,
  isDecimalAmount,
  isSafeAmountNumber,
} from "@obsidion/front-core"
import { formatDateLabel, formatTimeLabel } from "@obsidion/wallet-features/dateLabels"

/** `0x1234…abcd` — the app-wide middle ellipsis for addresses and hashes. */
export function shortAddr(value: string): string {
  return value.length <= 10 ? value : `${value.slice(0, 6)}…${value.slice(-4)}`
}

export { l1AddressParts, shortL1Addr } from "@obsidion/wallet-features/flows/l1Address"

export { normalizeAmountInput as decimalInput, tokenAmount } from "@obsidion/front-core"

/**
 * Field message for typed amount text the wallet will not accept; nothing while the field is empty.
 * A field read with `parseUnits` passes its token's `decimals`: it takes that precision and never
 * goes through a JS number, so it skips the number check.
 */
export function amountError(text: string, decimals?: number): string | undefined {
  if (!text) return undefined
  if (!isDecimalAmount(text)) return "Enter a number"
  const places = decimals ?? AMOUNT_MAX_DECIMALS
  if (decimalPlaces(text) > places) return `Use up to ${places} decimal places`
  if (decimals === undefined && !isSafeAmountNumber(text)) return "Amount is too large"
  return undefined
}

/** Typed amount as a number, or NaN when `amountError` would show (`2-`, `1e3`, `1.111`, spaces). */
export function parseAmount(text: string): number {
  return text && !amountError(text) ? Number(text) : NaN
}

/** MAX-button text: the balance floored to cents, so it passes `amountError` and can never overspend. */
export function floorToCents(atomic: bigint, decimals: number): string {
  return floorTo(atomic, decimals, AMOUNT_MAX_DECIMALS)
}

/** The balance floored to `places` decimals. */
export function floorTo(atomic: bigint, decimals: number, places: number): string {
  return formatUnits(floorAtomic(atomic, decimals, places), decimals)
}

/** `floorTo` in base units. */
export function floorAtomic(atomic: bigint, decimals: number, places: number): bigint {
  if (places >= decimals) return atomic
  return atomic - (atomic % 10n ** BigInt(decimals - places))
}

/** Wallet-side amount: what the user wants to land plus the fee, decimal-safe. */
export function chargedAmount(amount: string, fee: string, decimals: number): string | undefined {
  try {
    return formatUnits(parseUnits(amount.trim(), decimals) + parseUnits(fee, decimals), decimals)
  } catch {
    return undefined
  }
}

export {
  requestAmountLabel,
  toCents,
  tokenFigure,
  usd,
  usdAtomicFloor,
  usdBalance,
  usdFigure,
  usdFromCents,
}

export function tokenAtomicFloor(atomic: bigint, symbol: string, decimals = DEFAULT_DECIMALS) {
  const floored = floorToCents(atomic, decimals)
  return atomic > 0n && Number(floored) === 0 ? `<0.01 ${symbol}` : tokenFigure(floored, symbol)
}

/** `$1,234.56` from base units. */
export function usdAtomic(atomic: bigint, decimals: number = DEFAULT_DECIMALS): string {
  return usdBalance(formatUnits(atomic, decimals))
}

/** What a balance shows while the user hides balances. */
export const HIDDEN_BALANCE = "$••••••"

/** A dollar figure split at its cents, as a hero card sets them. */
export const splitCents = (text: string): { amount: string; fraction?: string } => {
  const dot = text.lastIndexOf(".")
  return dot < 0 ? { amount: text } : { amount: text.slice(0, dot), fraction: text.slice(dot) }
}

/** One timestamp shape for every activity row, over front-core's date/time labels. */
export function rowTimestamp(ms: number, now: number): string {
  return `${formatDateLabel(ms, now)}, ${formatTimeLabel(ms)}`
}

/** `Just now` / `5m ago` / `2h ago` / `Yesterday` / `3d ago`; older rows read as a date. */
export function relativeTimeLabel(ms: number, now: number): string {
  const minutes = Math.floor((now - ms) / 60_000)
  if (minutes < 1) return "Just now"
  if (minutes < 60) return `${minutes}m ago`
  const hours = Math.floor(minutes / 60)
  if (hours < 24) return `${hours}h ago`
  const days = Math.floor(hours / 24)
  if (days === 1) return "Yesterday"
  return days < 7 ? `${days}d ago` : formatDateLabel(ms, now)
}
