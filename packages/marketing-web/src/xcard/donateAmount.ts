import { donationQuery, type DonationLink } from "@obsidion/sdk/donation"

/** Whole dollars in, whole dollars out: the card offers dollar amounts only. */
export const PRESETS = [10, 50, 100]
export const DEFAULT_PRESET = 50
/** The wallet's public withdrawal limit; the wallet then holds the donor to the portal's cap, less the network fee. */
export const MAX_DOLLARS = 5_000

export const formatDollars = new Intl.NumberFormat("en-US", {
  style: "currency",
  currency: "USD",
  maximumFractionDigits: 0,
}).format

/** Base units to whole dollars, rounded down: the token is a dollar stablecoin. */
export const wholeDollars = (amount: bigint, decimals: number) =>
  Number(amount / 10n ** BigInt(decimals))

/** A whole positive number of dollars from `?amount=` or the Other field, or undefined. */
export const parseDollars = (text: string | null | undefined) =>
  /^\d{1,9}$/.test(text ?? "") && Number(text) > 0 ? Number(text) : undefined

/** The wallet's donate page for `link`, on `dollars`. */
export function donateUrl(walletOrigin: string, link: DonationLink, dollars: number): string {
  const query = donationQuery(link)
  query.set("amount", String(dollars))
  return `${walletOrigin}/d?${query}`
}

/** An https link and nothing else, so a link's terms never become a script URL. */
export function httpsUrl(text: string | undefined): string | undefined {
  try {
    return text && new URL(text).protocol === "https:" ? text : undefined
  } catch {
    return undefined
  }
}
