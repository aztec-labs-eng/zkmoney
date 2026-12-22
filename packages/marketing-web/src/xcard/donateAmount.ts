import { donationQuery, type DonationLink } from "@obsidion/sdk/donation"

export const PRESETS = [10, 50, 100]
export const DEFAULT_PRESET = 50
export const MAX_DOLLARS = 5_000

export const formatDollars = new Intl.NumberFormat("en-US", {
  style: "currency",
  currency: "USD",
  maximumFractionDigits: 0,
}).format

export const wholeDollars = (amount: bigint, decimals: number) =>
  Number(amount / 10n ** BigInt(decimals))

export const parseDollars = (text: string | null | undefined) =>
  /^\d{1,6}$/.test(text ?? "") && Number(text) > 0 ? Number(text) : undefined

export function donateUrl(walletOrigin: string, link: DonationLink, dollars: number): string {
  const query = donationQuery(link)
  query.set("amount", String(dollars))
  return `${walletOrigin}/d?${query}`
}
