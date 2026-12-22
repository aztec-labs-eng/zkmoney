import { DEFAULT_DECIMALS } from "@obsidion/core/constants"
import type { Money } from "@obsidion/front-core/headless"
import { groupedCents } from "./groupedCents"
import { fixedCents } from "./money"

export function toCents(amount: bigint, decimals: number, up: boolean): bigint {
  if (decimals <= 2) return amount * 10n ** BigInt(2 - decimals)
  const step = 10n ** BigInt(decimals - 2)
  const whole = amount / step
  return up && amount % step !== 0n ? whole + 1n : whole
}

export function usd(amount: number): string {
  return `$${amount.toFixed(2)}`
}

export function usdFromCents(cents: bigint): string {
  const sign = cents < 0n ? "-" : ""
  const abs = cents < 0n ? -cents : cents
  return `${sign}$${(abs / 100n).toLocaleString("en-US")}.${String(abs % 100n).padStart(2, "0")}`
}

export function usdAtomicFloor(atomic: bigint, decimals: number = DEFAULT_DECIMALS): string {
  return usdFromCents(toCents(atomic, decimals, false))
}

export function usdCharge(atomic: bigint, decimals: number = DEFAULT_DECIMALS): string {
  const cents = toCents(atomic, decimals, false)
  return atomic > 0n && cents === 0n ? "<$0.01" : usdFromCents(cents)
}

export function usdWhole(atomic: bigint, decimals: number): string {
  return `$${(atomic / 10n ** BigInt(decimals)).toLocaleString("en-US")}`
}

export function usdBalance(balance: string): string {
  const n = Number(balance)
  if (!Number.isFinite(n)) return `$${balance}`
  return `$${n.toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`
}

export function tokenFigure(display: string, symbol: string): string {
  return `${groupedCents(display) ?? display} ${symbol}`
}

export function requestAmountLabel(amount: Money): string {
  return amount.atomic > 0n ? usdBalance(fixedCents(amount)) : "Any amount"
}

export function usdFigure(display: string): string {
  const n = Number(display)
  if (!Number.isFinite(n)) return display
  if (n > 0 && n < 0.005) return "<$0.01"
  return `$${n.toFixed(2)}`.replace(/\.00$/, "")
}

const FINE: ReadonlySet<string> = new Set(["ETH", "WETH", "BTC", "WBTC", "CBBTC", "TBTC"])

export const countsInOwnUnits = (symbol: string): boolean => FINE.has(symbol.toUpperCase())

export function displayDecimals(symbol: string): number {
  return countsInOwnUnits(symbol) ? 5 : 2
}

export function assetFigure(
  units: bigint,
  decimals: number,
  symbol: string,
  places: { min?: number; max?: number } = {},
): string {
  return `${assetAmount(units, decimals, symbol, places)} ${symbol}`
}

export function assetAmount(
  units: bigint,
  decimals: number,
  symbol: string,
  places: { min?: number; max?: number } = {},
): string {
  const most = Math.min(places.max ?? displayDecimals(symbol), decimals)
  const scale = 10n ** BigInt(most)
  const shown = units / 10n ** BigInt(decimals - most)
  if (units > 0n && shown === 0n) return `<0.${"1".padStart(most, "0")}`
  const fraction = String(shown % scale)
    .padStart(most, "0")
    .replace(/0+$/, "")
    .padEnd(Math.min(places.min ?? 0, most), "0")
  return `${shown / scale}${fraction ? `.${fraction}` : ""}`
}

export const tokenLabel = (token: { symbol: string; label?: string }) => token.label ?? token.symbol

export function coinFigure(
  atomic: bigint,
  decimals: number,
  symbol: string,
  label = symbol,
): string {
  const places = Math.min(displayDecimals(symbol), decimals)
  const step = 10n ** BigInt(decimals - places)
  const sign = atomic < 0n ? "-" : ""
  const abs = atomic < 0n ? -atomic : atomic
  const units = (abs + step / 2n) / step
  if (abs > 0n && units === 0n) return `<0.${"1".padStart(places, "0")} ${label}`
  const scale = 10n ** BigInt(places)
  const whole = (units / scale).toLocaleString("en-US")
  const fraction = String(units % scale).padStart(places, "0")
  const shown =
    displayDecimals(symbol) === 2 ? fraction.replace(/^00$/, "") : fraction.replace(/0+$/, "")
  return `${sign}${whole}${shown ? `.${shown}` : ""} ${label}`
}
