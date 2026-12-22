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

export function shortAddr(value: string): string {
  return value.length <= 10 ? value : `${value.slice(0, 6)}…${value.slice(-4)}`
}

export { l1AddressParts, shortL1Addr } from "@obsidion/wallet-features/flows/l1Address"

export { normalizeAmountInput as decimalInput, tokenAmount } from "@obsidion/front-core"

export function amountError(text: string, decimals?: number): string | undefined {
  if (!text) return undefined
  if (!isDecimalAmount(text)) return "Enter a number"
  const places = decimals ?? AMOUNT_MAX_DECIMALS
  if (decimalPlaces(text) > places) return `Use up to ${places} decimal places`
  if (decimals === undefined && !isSafeAmountNumber(text)) return "Amount is too large"
  return undefined
}

export function parseAmount(text: string): number {
  return text && !amountError(text) ? Number(text) : NaN
}

export function floorToCents(atomic: bigint, decimals: number): string {
  return floorTo(atomic, decimals, AMOUNT_MAX_DECIMALS)
}

export function floorTo(atomic: bigint, decimals: number, places: number): string {
  return formatUnits(floorAtomic(atomic, decimals, places), decimals)
}

export function floorAtomic(atomic: bigint, decimals: number, places: number): bigint {
  if (places >= decimals) return atomic
  return atomic - (atomic % 10n ** BigInt(decimals - places))
}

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

export function usdAtomic(atomic: bigint, decimals: number = DEFAULT_DECIMALS): string {
  return usdBalance(formatUnits(atomic, decimals))
}

export const HIDDEN_BALANCE = "$••••••"

export const splitCents = (text: string): { amount: string; fraction?: string } => {
  const dot = text.lastIndexOf(".")
  return dot < 0 ? { amount: text } : { amount: text.slice(0, dot), fraction: text.slice(dot) }
}

export function rowTimestamp(ms: number, now: number): string {
  return `${formatDateLabel(ms, now)}, ${formatTimeLabel(ms)}`
}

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
