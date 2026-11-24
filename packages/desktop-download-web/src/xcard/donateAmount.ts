/** Whole dollars in, whole dollars out: the card offers dollar amounts only. */

export const PRESETS = [10, 50, 100] as const
export const DEFAULT_PRESET = 50

/**
 * The most the card offers: the wallet's public withdrawal limit. The wallet takes the lower of it
 * and the portal's cap, less the network fee, and holds the donor to that exact amount.
 */
export const MAX_DOLLARS = 5_000

const DOLLARS = new Intl.NumberFormat("en-US", {
  style: "currency",
  currency: "USD",
  maximumFractionDigits: 0,
})

export function formatDollars(dollars: number | bigint): string {
  return DOLLARS.format(dollars)
}

/** Base units to whole dollars, rounded down: the token is a dollar stablecoin. */
export function wholeDollars(amount: bigint, decimals: number): number {
  return Number(amount / 10n ** BigInt(decimals))
}

/** A whole number of dollars from `?amount=` or the Other field, or undefined for anything else. */
export function parseDollars(text: string | null | undefined): number | undefined {
  if (!text || !/^\d{1,9}$/.test(text)) return undefined
  const dollars = Number(text)
  return dollars > 0 ? dollars : undefined
}

/** The wallet page that confirms the donation. */
export function donateUrl(walletOrigin: string, code: string, dollars: number): string {
  return `${walletOrigin}/d/${encodeURIComponent(code)}?amount=${dollars}`
}

/** An https link and nothing else, so a link's terms never become a script URL. */
export function httpsUrl(text: string | undefined): string | undefined {
  if (!text) return undefined
  try {
    return new URL(text).protocol === "https:" ? text : undefined
  } catch {
    return undefined
  }
}
