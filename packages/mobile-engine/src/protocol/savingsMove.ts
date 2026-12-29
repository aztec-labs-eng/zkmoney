/** Moving money between the wallet and Savings: Add to Savings and Move to Wallet. */
import type { EngineDollars, TermsLink } from "./savings"

/** A move as the person types it on the web's move sheet. */
export interface SavingsMoveAsk {
  /** `in` adds the wallet's money to Savings, `out` moves Savings' money to the wallet. */
  direction: "in" | "out"
  /** The vault the move goes through, one of a quote's `choices`. Absent: the one the web picks. */
  holding?: string
  /** The typed dollar figure as decimal text, such as "12.50". */
  amount: string
  /** MAX stands: the move takes all it can, whatever `amount` says. */
  max?: true
}

/** The vault a move goes through, as the review names it. */
export interface SavingsMoveVault {
  id: string
  /** Its asset's symbol, once read. */
  symbol?: string
  /** The profile's name for its rate, such as "Sky Savings Rate". */
  name?: string
  /** Its yearly rate at 18 decimals, as decimal text; absent until read. */
  rate?: string
  /** A move in only: the provider whose terms the person accepts, and its terms. */
  terms?: { provider: string; links: TermsLink[] }
  /** A move in only: this account already accepted this vault's terms on this phone. */
  termsAccepted?: true
}

/** Why a move can't go, as wallet-features' `savingsMoveProblems` says it. */
export type SavingsMoveProblem =
  /** The vault's provider has no words for its terms, so it takes no money. */
  | { kind: "noTerms" }
  /** More than the vault holds, though another vault holds some. */
  | { kind: "overVault" }
  /** More than the source holds. */
  | { kind: "overspent" }
  /** With its fee on top, the move takes `amount` from the wallet, more than it holds. */
  | { kind: "feeOverspent"; amount: EngineDollars }
  /** Over the public limit, the network's limit for one move, or no valuation to check them by. */
  | { kind: "limit"; limit: "public" | "protocol" | "valuation" }
  /** The move can't be priced: its fee would be `fee`, which the move can't cover, or unread. */
  | { kind: "price"; fee?: EngineDollars }

/** A move's figures, as the web's move sheet shows them on its amount and review steps. */
export interface SavingsMoveQuote {
  /** The direction the move takes: only out while the profile lists none of Savings' vaults. */
  direction: "in" | "out"
  /** Absent while Savings has no vault the move can go through. */
  vault?: SavingsMoveVault
  /**
   * Every vault the move can go through, by `EngineSavingsLine` id in Savings' order, as the web's
   * sheet offers them: each listed one moving in, each with shares moving out.
   */
  choices: string[]
  /** What the source holds: the wallet's balance moving in, the vault's worth moving out. */
  available?: EngineDollars
  /** What MAX moves; absent while nothing can move. */
  max?: EngineDollars
  /** A move in pays its fee on top, so Savings receives what was typed. MAX has nothing on top. */
  feeOnTop: boolean
  /** Absent until the typed figure, or MAX, can be priced, and when the price read failed. */
  price?: {
    /** What leaves the source. */
    leaves: EngineDollars
    /** What lands, about. */
    lands: EngineDollars
    fee: EngineDollars
    /** The withdrawal executor's fee, which `fee` includes, and who receives it. */
    protocolFee?: { amount: EngineDollars; to?: string }
  }
  /** In the order the web shows them, one at a time: the first is the one it shows. */
  problems: SavingsMoveProblem[]
}

/**
 * A move the person confirmed on its review. `amount` is the figure the review showed, MAX's under
 * `max`. Funds going in name the vault whose terms the person accepted.
 */
export type SavingsMove = SavingsMoveAsk &
  ({ direction: "in"; terms: string } | { direction: "out" })

export interface SavingsMoveRequests {
  /** Prices a move between the wallet and Savings. It moves nothing. */
  quoteSavingsMove: { params: SavingsMoveAsk; result: SavingsMoveQuote }
}
