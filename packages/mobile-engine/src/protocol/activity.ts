/** The account's activity: every movement of its funds. */

/** A figure in a token's base units: whole units as decimal text, and the token's decimals. */
export interface EngineAmount {
  atomic: string
  decimals: number
}

/**
 * The other side of a transfer: the name the chain verified for it, and its L2 address. A transfer
 * from the zero address is the faucet's.
 */
export interface Counterparty {
  tag?: string
  address?: string
  faucet?: true
}

/** Why a deposit's funds still wait at its address, in the words every front shows. DEP.10. */
export interface DepositWaiting {
  /** The deposit address, which the `recheck` action names. */
  sipaAddress: string
  /** For the row. */
  short: string
  headline: string
  /** Where the funds are and what can move them, under the headline. */
  funds?: string
  /** The rest of the explanation, for the details. */
  lines: string[]
  /** When the read the words rest on started, in ms since 1970. */
  checkedAt?: number
  /** A `recheck` could change the answer. */
  canCheckAgain: boolean
}

/** A transaction's own state. */
export type TxState = "pending" | "success" | "failed"

/** One movement of the account's funds, as the activity lists it. */
export type ActivityItem = {
  id: string
  /** When it happened, in ms since 1970. */
  ts: number
  /** Out of the balance, or into it. */
  direction: "in" | "out"
  pending: boolean
  /** Absent while a deposit's amount is not read. */
  amount?: EngineAmount
  /** The L2 transaction, and its page on the network's explorer. */
  tx?: { hash: string; url: string }
  /** What the sender wrote on it. */
  note?: string
} & (
  | { kind: "transfer"; state: TxState; counterparty: Counterparty }
  | {
      kind: "paylink"
      state: TxState
      /** A link this account made; else one it claimed. */
      created: boolean
      /** The row's title and badge, in front-core's words, which every front shows. */
      title: string
      label?: string
      /** The link, while whoever holds it can still claim it. */
      url?: string
      /** When its claim window ends, in seconds since 1970. */
      claimableUntil?: number
    }
  | {
      kind: "deposit"
      /** The deposit's badge, in front-core's words. Absent once the balance holds it. */
      label?: string
      /** The figure is what reached the deposit address, which the balance may never gain. */
      gross?: true
      /** Its funds wait at the deposit address past when the sweep was due. DEP.10. */
      stuck?: true
      /** Why its funds still wait, while front-core says a reason. Absent while `stuck` is set. DEP.10. */
      waiting?: DepositWaiting
    }
)

/** The account's activity, newest first. */
export interface EngineActivity {
  items: ActivityItem[]
  /** False until the page has read what it stored, so an empty list may not be empty yet. */
  complete: boolean
}
