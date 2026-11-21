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
      /**
       * What `recoverPaylink` does for a link this account made and nobody has claimed: a cancel
       * inside its refund window, else a reclaim once it expires. Absent until chain time is read.
       */
      recovery?: "cancel" | "reclaim"
      /** When its cancel window closes, in seconds since 1970. */
      refundableUntil?: number
    }
  | {
      kind: "deposit"
      /** The deposit's badge, in front-core's words. Absent once the balance holds it. */
      label?: string
      /** The figure is what reached the deposit address, which the balance may never gain. */
      gross?: true
    }
)

/** The account's activity, newest first. */
export interface EngineActivity {
  items: ActivityItem[]
  /** False until the page has read what it stored, so an empty list may not be empty yet. */
  complete: boolean
}

export interface ActivityRequests {
  /** Reads the account's links from the chain again now, such as when their screen opens. */
  recheckLinks: { params: null; result: null }
}
