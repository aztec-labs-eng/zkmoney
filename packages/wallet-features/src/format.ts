/** Money formatting every front shares: whole cents, dollar figures and coin figures. */
import { DEFAULT_DECIMALS } from "@obsidion/core/constants"
import { spotUsd, type AssetPrice, type Money } from "@obsidion/front-core/headless"
import { groupedCents } from "./groupedCents"
import { fixedCents } from "./money"

/** Whole cents, rounded up or down in the token's integer arithmetic. */
export function toCents(amount: bigint, decimals: number, up: boolean): bigint {
  if (decimals <= 2) return amount * 10n ** BigInt(2 - decimals)
  const step = 10n ** BigInt(decimals - 2)
  const whole = amount / step
  return up && amount % step !== 0n ? whole + 1n : whole
}

/** `$12.34` — two-decimal dollars for a whole-token (USD-pegged) display amount. */
export function usd(amount: number): string {
  return `$${amount.toFixed(2)}`
}

/** `$1,234.56` from whole cents. */
export function usdFromCents(cents: bigint): string {
  const sign = cents < 0n ? "-" : ""
  const abs = cents < 0n ? -cents : cents
  return `${sign}$${(abs / 100n).toLocaleString("en-US")}.${String(abs % 100n).padStart(2, "0")}`
}

/**
 * `$1,234.56` from base units with the cents truncated, as the ticking Savings balance shows them;
 * every Savings dollar figure uses it so none disagrees with the balance by a cent.
 */
export function usdAtomicFloor(atomic: bigint, decimals: number = DEFAULT_DECIMALS): string {
  return usdFromCents(toCents(atomic, decimals, false))
}

/**
 * `$0.10` from base units with the cents truncated, or `<$0.01` for a charge under a cent, so a
 * charge never reads as free.
 */
export function usdCharge(atomic: bigint, decimals: number = DEFAULT_DECIMALS): string {
  const cents = toCents(atomic, decimals, false)
  return atomic > 0n && cents === 0n ? "<$0.01" : usdFromCents(cents)
}

/** `$12,480`: whole dollars from base units, the cents dropped. */
export function usdWhole(atomic: bigint, decimals: number): string {
  return `$${(atomic / 10n ** BigInt(decimals)).toLocaleString("en-US")}`
}

/** `$1,234.56` — a balance string with thousands separators. */
export function usdBalance(balance: string): string {
  const n = Number(balance)
  if (!Number.isFinite(n)) return `$${balance}`
  return `$${n.toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`
}

/** `0.25 USDC` / `1,200 DAI`: a token amount by {@link groupedCents}. */
export function tokenFigure(display: string, symbol: string): string {
  return `${groupedCents(display) ?? display} ${symbol}`
}

/** Request-link face: grouped dollars, or "Any amount" when the row carries no fixed amount. */
export function requestAmountLabel(amount: Money): string {
  return amount.atomic > 0n ? usdBalance(fixedCents(amount)) : "Any amount"
}

/** `$115` / `$0.50` / `<$0.01` — dollars from a decimal display string; whole amounts drop the cents. */
export function usdFigure(display: string): string {
  const n = Number(display)
  if (!Number.isFinite(n)) return display
  // A charge that rounds to nothing still charges: never render it as free.
  if (n > 0 && n < 0.005) return "<$0.01"
  return `$${n.toFixed(2)}`.replace(/\.00$/, "")
}

const FINE: ReadonlySet<string> = new Set(["ETH", "WETH", "BTC", "WBTC", "CBBTC", "TBTC"])

/** Whether a coin's amounts read in its own units: an ETH or BTC coin, never a stablecoin. */
export const countsInOwnUnits = (symbol: string): boolean => FINE.has(symbol.toUpperCase())

/** The decimals a coin's amounts show: 5 for ETH and BTC coins, 2 for stablecoins. */
export function displayDecimals(symbol: string): number {
  return countsInOwnUnits(symbol) ? 5 : 2
}

/**
 * `0.04213 ETH`: `units` floored to the decimals the coin shows, or to `places.max`, so a figure
 * never states more than there is, and padded to `places.min`. Units too few to show read as less
 * than the smallest figure, never as none.
 */
export function assetFigure(
  units: bigint,
  decimals: number,
  symbol: string,
  places: { min?: number; max?: number } = {},
): string {
  const most = Math.min(places.max ?? displayDecimals(symbol), decimals)
  const scale = 10n ** BigInt(most)
  const shown = units / 10n ** BigInt(decimals - most)
  if (units > 0n && shown === 0n) return `<0.${"1".padStart(most, "0")} ${symbol}`
  const fraction = String(shown % scale)
    .padStart(most, "0")
    .replace(/0+$/, "")
    .padEnd(Math.min(places.min ?? 0, most), "0")
  return `${shown / scale}${fraction ? `.${fraction}` : ""} ${symbol}`
}

/** What a bridge token is shown as: its label, else its symbol. */
export const tokenLabel = (token: { symbol: string; label?: string }) => token.label ?? token.symbol

/**
 * `23.94 USDC` / `0.01234 ETH`: an amount rounded half up to its coin's display decimals, grouped.
 * Stablecoins keep both cents unless whole; fine coins drop trailing zeros. Dust never reads as zero.
 */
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

/**
 * `$0.10`: what `units` of a token with `decimals` are worth at `price`. Absent while the price
 * is unread.
 */
export const unitsUsd = (
  units: bigint,
  decimals: number,
  price: Pick<AssetPrice, "usd"> | undefined,
): string | undefined => (price ? usdCharge(spotUsd(units, decimals, price)) : undefined)
