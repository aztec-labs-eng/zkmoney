/** The account's Savings: vault shares the account holds, and the moves between them and the wallet. */

/** Dollars in whole base units as decimal text, which can exceed what a JSON number holds. */
export interface EngineDollars {
  atomic: string
  decimals: number
}

/** A link to a provider's terms, as the profile names it. */
export interface TermsLink {
  label: string
  url: string
}

/** One vault Savings lists or the account holds shares of. */
export interface EngineSavingsLine {
  id: string
  /** The profile's name for its rate, such as "Sky Savings Rate"; else its asset's symbol, once read. */
  name?: string
  /** Who runs it, as the profile names them. */
  provider?: string
  /** Its yearly rate at 18 decimals, as decimal text; absent until read. */
  rate?: string
  /** `rate` as the web shows it, to the nearest tenth: "4.8%". */
  rateText?: string
  /**
   * What its shares are worth; absent until read, and at $0 while the boot sync runs or Savings is
   * `rebuilding`.
   */
  balance?: EngineDollars
  /** Its asset's symbol, such as "USDS", which names its coin; absent until read. */
  symbol?: string
  /** Money can move into it: the profile lists it and words its terms. */
  open: boolean
  /** The profile marks it new, as the web's "New" tag does. */
  isNew?: true
  /** The account holds shares of it, so money can move out of it. */
  held?: true
  /** The provider's terms a move into it accepts. Empty when the profile words none. */
  terms: TermsLink[]
  /** Where its yield comes from, in the profile's words. */
  yieldFrom?: string
  /** When money can move back to the wallet, in the profile's words, such as "Any time". */
  moveBack?: string
  /** How risky it is, in the profile's words. */
  risk?: string
}

/** The account's Savings, as the web wallet's Savings view reads it. */
export interface EngineSavings {
  /**
   * Savings shows: this session's first balance is read, or the balance store holds Savings' shares
   * from an earlier session, and the profile lists a vault or the account holds one.
   */
  shown: boolean
  /**
   * This session read every line's shares, not only an earlier one, and a price read answered. Also
   * when the wallet lists no vault and this session read that the account holds none. Never while
   * the boot sync runs.
   */
  complete: boolean
  /**
   * This session has not yet read the account's moves back from the chain, or one it read has not
   * landed, so money another device moved, or this one before a log-out, may be missing: no $0 is
   * known, and `balance` and a line's can still grow.
   */
  rebuilding?: true
  /**
   * What Savings holds, with the money moving into it that has left the wallet, so the figure never
   * drops while a move lands. Absent until every line's shares are stored or read, and priced. $0
   * once this session reads that the account holds none of the vaults, with none listed. Absent
   * at $0 while the boot sync runs, and while `rebuilding`.
   */
  balance?: EngineDollars
  /** The money on its way into Savings, which `balance` already counts. Absent while none is. */
  arriving?: EngineDollars
  /**
   * What the shares earned so far; absent until read, while nothing was ever held, and at $0 while
   * the boot sync runs or Savings is `rebuilding`.
   */
  earned?: EngineDollars
  /** The yearly rate across the lines, weighted by what each holds, at 18 decimals as decimal text. */
  rate?: string
  /** `rate` as the web shows it, to the nearest tenth: "4.5%". */
  rateText?: string
  /** The rate a move in earns, at 18 decimals as decimal text: the highest a listed vault offers. */
  offered?: string
  /** `offered` as the web shows it, to the nearest tenth. */
  offeredText?: string
  /**
   * How long a move confirmed now takes, either way, as the web words it after a vault's Move back:
   * "about 40 min". Absent until the rollup's timing is read.
   */
  moveEta?: string
  /**
   * In the profile's order, then each vault the profile no longer lists that the account holds.
   * Empty until every line's shares are stored or read and the first price read answered.
   */
  lines: EngineSavingsLine[]
}

/** Where a move between the wallet and Savings stands. */
export type SavingsMoveState = "moving" | "delayed" | "done" | "failed" | "recovered" | "stranded"
