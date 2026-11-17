/** The account's Savings: its lines, as front-core's Savings line values them. */
import type { EngineMove } from "./move"

/** One line: a holding the profile lists, or one the account holds shares of. */
export interface EngineSavingsLine {
  /** The holding's id, as the profile names it, e.g. `fea-sky-v6`. */
  id: string
  /** The vault asset's symbol. Absent until the line's price is read. */
  symbol?: string
  /** The shares held, in base units as decimal text. Absent until the balance reads them. */
  shares?: string
  /** The share token's decimals. Absent until the line's price is read. */
  shareDecimals?: number
  /** What the shares redeem for, in dollars at `EngineSavings.decimals`. Absent until both are read. */
  valueAtomic?: string
  /** The vault's yearly rate, as a fraction. Absent before the vault is a window old, or when unread. */
  rate?: number
  /** When the price was read, in ms since the epoch. */
  priceReadAt?: number
}

export interface EngineSavings {
  /** Whether the app offers Savings: the profile lists a holding the deployment has, or the account holds a line. */
  available: boolean
  /** Every line's shares are read and the first price read has answered, with a price or not. */
  hydrated: boolean
  /** The decimals of every dollar figure here. */
  decimals: number
  lines: EngineSavingsLine[]
  /** What Savings is worth, in dollars. Absent until every line with shares is priced. */
  totalAtomic?: string
  /** The move between Main and Savings, while one is open. */
  move?: EngineMove
}
