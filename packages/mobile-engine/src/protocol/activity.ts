/** The account's activity: every movement of its funds. */
import type { EngineDollars, SavingsMoveState } from "./savings"

/**
 * The other side of a transfer, the name the chain verified for it and its L2 address, or the contact
 * a request was sent to.
 */
export interface Counterparty {
  tag?: string
  address?: string
}

/** A transaction's own state. */
export type TxState = "pending" | "success" | "failed"

/**
 * Set on a failed payment whose money never left the balance, and why: zk.money `closed` before it
 * went out, or it `failed`. Absent on one whose money left, such as a withdrawal that needs recovery.
 */
export type Unsent = "closed" | "failed"

/** One movement of the account's funds, as the activity lists it, in the web wallet's words. */
export type ActivityItem = {
  id: string
  /** When it happened, in ms since 1970. */
  ts: number
  /** Out of the balance, or into it. */
  direction: "in" | "out"
  pending: boolean
  /** Whom the funds moved with, or what moved them. */
  title: string
  /** The row's figure. Signed when it moves the balance, such as "+$25"; else unsigned. */
  amount: string
  /** The row's badge. */
  label?: string
  /** The transaction and its explorer page: on L2, or for a deposit the L1 transfer that funded it. */
  tx?: { hash: string; url: string }
  /** What the sender wrote on it. */
  note?: string
  /** The Operation that made a paylink, a withdrawal or a move, which the payment names it by. */
  operationId?: string
} & (
  | {
      kind: "transfer"
      state: TxState
      counterparty: Counterparty
      /** Why it failed. */
      error?: string
      unsent?: Unsent
    }
  | {
      kind: "paylink"
      state: TxState
      /** A link this account made; else one it claimed. */
      created: boolean
      /** Why it failed. */
      error?: string
      unsent?: Unsent
      /** The link to share, while whoever holds it can still claim it. */
      url?: string
      /** When its claim window ends, in seconds since 1970. */
      claimableUntil?: number
      /**
       * A link this account made that nobody has claimed, inside its cancel window by the chain's
       * time: `cancelPaylink` takes its money back to the balance.
       */
      cancellable?: true
    }
  | {
      kind: "deposit"
      /**
       * The wallet that sent it, as the web names it: a bridge's depositor on the chain it left, else
       * the sender of its funding transfer. Absent until its funding is read, never a bridge's relayer.
       */
      from?: string
      /** The @tag it registered, which the web names its row by. */
      tag?: string
      /**
       * A deposit no sweep can move, marked Needs recovery: the address it sits at, and the web
       * wallet, whose Recover sends it to an Ethereum wallet. The app has no recovery of its own.
       * `pending` while the page lacks the deposit's message secret, half the recovery key, without
       * which the web can't recover it either.
       */
      recovery?: { address: string; url: string } | { pending: true }
    }
  | {
      /** A withdrawal to an Ethereum address, which oxide's relayer pays on L1. */
      kind: "withdrawal"
      /** `failed` too once a recovery paid the funds back. */
      state: TxState
      unsent?: Unsent
      address: string
      /** The chain Across carried it to, when not Ethereum. */
      network?: string
      /** The coin it arrives as: DAI, the one a swap pays out, such as USDC, or an investing asset's. */
      coin?: string
      /**
       * Set on an investing asset's withdrawal, which takes from Investments and not the wallet: the
       * asset's symbol, as its line in the `invest` Store has it, and the units it takes, exact, as
       * decimal text.
       */
      invest?: { symbol: string; amount: string }
    }
  | {
      /**
       * A request this account made, with an amount: a link, or one it sent a contact. A paid link
       * lists as the transfer that paid it once the page holds that transfer.
       */
      kind: "request"
      paid: boolean
      /** A request link; else a request sent to the contact the title names. */
      link: boolean
      /** The contact a request was sent to. A link has none. */
      counterparty?: Counterparty
      /** A request link whose payment the page has seen, before it lists as paid. */
      detected?: true
      /** The link to share, while the request link is unpaid. */
      url?: string
    }
  | {
      /**
       * A split this account made with a share still unpaid: its unpaid shares' requests, folded into
       * one row where its first share lists, as wallet-features' `withSplitEntries` folds them. Its
       * `amount` is what they add up to, unsigned, and its `title` the split's note. It opens the
       * split's page (`splitPageAction`).
       */
      kind: "split"
      index: number
      /** Its shares, and how many of them are paid, once the split itself is read. */
      count?: number
      paidCount?: number
      /** Its cancel is publishing (`held`, dimmed), or just published (`now`, folding away). */
      going?: "held" | "now"
    }
  | {
      /**
       * A move between the wallet and Savings, as the wallet's activity lists it: `in` adds money
       * to Savings, `out` moves it back, and `switch` moves it between two vaults. Its `amount`
       * is signed for the wallet's balance. `tx` is its burn on L2.
       */
      kind: "savingsMove"
      move: "in" | "out" | "switch"
      state: SavingsMoveState
      /** The move as Savings' own list shows it: its title, and its figure signed for Savings. */
      savings: { title: string; amount: string }
      /** The vault it moved into or out of: the id of a line the `savings` Store lists. */
      vault?: string
      /** Its burn's withdrawal id, which the burn's notifications name before its hash is known. */
      burn?: string
      /** How long it still takes while on its way, in the web's words: "About 12 min left". */
      eta?: string
      /** The network fee it paid, in dollars, once its quote and its vault's price are read. */
      fee?: EngineDollars
      /** When it landed, in ms since 1970. */
      endedAt?: number
      /** A move an old version left unfinished: the web wallet, whose Withdraw recovers it. */
      recovery?: { url: string }
    }
)

/**
 * An item's row, in the words, color and marks the web wallet's Activity gives it (wallet-features'
 * `entryRow`). The app writes the time its line ends with.
 */
export interface ActivityRowWords {
  /** The other side, such as "@ada", "USDS vault" or "Ethereum". */
  title: string
  /** What the line under the title says before the time, such as "Moved from Wallet"; may be empty. */
  lead: string
  /** Whether the time follows `lead`: an item on its way says what it is doing instead. */
  timed: boolean
  /** The figure: signed when it moves the balance, unsigned between the wallet and Savings. */
  amount: string
  /** "in" a credit, "out" the primary color, "muted" while it runs, "failed" struck out. */
  tone: "in" | "out" | "muted" | "failed"
  /** The tile's glyph. */
  icon: "arrow-up-right" | "arrow-down-left" | "arrow-down" | "arrow-line-right" | "link"
  /** Whose initial fills the tile in the glyph's place: the contact an open request is to or from. */
  person?: string
  /** The mark on the tile's corner, and what it says to a screen reader. */
  badge?: { state: "progress" | "failed" | "waiting" | "recovery"; label: string }
}

/** An item as the activity lists it, with its row. */
export type ActivityEntry = ActivityItem & {
  row: ActivityRowWords
  /** A Savings move's row on the Savings page, which sees it from Savings' side. */
  savingsRow?: ActivityRowWords
  filed: FiledAs
  /**
   * Set until the item settles, while Activity and Wallet leave it out, as the web's do: the page
   * that lists it, or `nowhere` for a link still being funded or claimed.
   */
  listedOn?: "requests" | "paylinks" | "nowhere"
}

/** What Activity's filters read of an item, as the web's page files it. */
export interface FiledAs {
  /** Its Type chip; an unpaid request has none. */
  type?: "sent" | "received" | "deposits" | "withdrawals" | "moves"
  status: "completed" | "inProgress" | "failed"
  /** It moves an investing asset, so it is Investments' and not Wallet's. */
  invests?: true
  /** The vaults a Savings move took from or put into. */
  vaults?: string[]
}

/** An open request a contact sent the account, which Requests lists and Activity never does. */
export interface ReceivedRequest {
  id: string
  ts: number
  /** Who sent it, whose chat holds it. */
  tag: string
  row: ActivityRowWords
}

/** The account's activity, newest first. */
export interface EngineActivity {
  items: ActivityEntry[]
  /**
   * The open requests the contacts sent, newest first. Absent until the contacts and the requests'
   * payments are read, without which a paid one would list.
   */
  received?: ReceivedRequest[]
  /** The contacts could not be read, so `received` stays absent until the page loads again. */
  requestsUnavailable?: true
  /**
   * Set while the investing assets are unread, so nothing yet tells Investments' items from
   * Wallet's. `failed` once the read gave up, which `readInvest` starts again.
   */
  investing?: "pending" | "failed"
  /**
   * The ENS primary name of each Ethereum wallet the items name (a deposit's `from`, a withdrawal's
   * `address`), by lowercase address. Absent until one is read.
   */
  ensNames?: Record<string, string>
  /** False until the page has read what it stored, so an empty list may not be empty yet. */
  complete: boolean
}

/** An activity export: its name, such as `zkmoney-activity-2026-12-31.csv`, and its rows. */
export interface ActivityFile {
  name: string
  csv: string
}

export interface ActivityRequests {
  /** Main's or Savings' whole activity as a CSV file, as the web's Export CSV saves it. */
  exportActivity: { params: { account: "main" | "savings" }; result: ActivityFile }
}
