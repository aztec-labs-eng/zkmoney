import { parseUnits } from "viem"

export interface MoneyOptions {
  /** Keep `.00` on a whole amount, for a headline figure. */
  cents?: boolean
  /** Name the token after the figure, `12.50 DAI`, in place of the leading `$`. */
  unit?: string
  /**
   * Which way a figure between cents goes; half up by default. An amount the reader must send rounds
   * up, so sending it always covers it; an amount held or a most-to-send rounds down.
   */
  round?: "up" | "down"
}

/**
 * The one money formatter: `$1,240`, `$46.50`, `<$0.01`. No figure ever shows more than two
 * decimals. The figure is always positive: which side of a balance it falls on is carried by the
 * surrounding wording ("owes" / "is owed"), never by a sign.
 */
export function money(atomic: bigint, decimals: number, opts: MoneyOptions = {}): string {
  const value = atomic < 0n ? -atomic : atomic
  const scale = 10n ** BigInt(decimals)
  const cents =
    opts.round === "up"
      ? (value * 100n + scale - 1n) / scale
      : opts.round === "down"
      ? (value * 100n) / scale
      : (value * 200n + scale) / (2n * scale)
  const label = (figure: string) => (opts.unit ? `${figure} ${opts.unit}` : `$${figure}`)
  // A charge that rounds to nothing still charges: never render it as free.
  if (cents === 0n && value > 0n) return `<${label("0.01")}`
  const whole = (cents / 100n).toString().replace(/\B(?=(\d{3})+(?!\d))/g, ",")
  const frac = cents % 100n
  if (frac === 0n && !opts.cents) return label(whole)
  return label(`${whole}.${frac.toString().padStart(2, "0")}`)
}

const NUMBER_DECIMALS = 6

/** `money` for an amount already in whole dollars. */
export function dollars(amount: number, opts?: MoneyOptions): string {
  if (!Number.isFinite(amount)) return `$${amount}`
  return money(parseUnits(amount.toFixed(NUMBER_DECIMALS), NUMBER_DECIMALS), NUMBER_DECIMALS, opts)
}
