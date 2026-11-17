/** The account's activity: every movement of its funds. */

import type { EngineFailure } from "../protocol"
import type { WithdrawCoin } from "./withdraw"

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

/**
 * Where a withdrawal is: in flight from `submitting` to `bridging`, then `done`, `recoverable`,
 * `recovered` or `failed`. `swapping`, `bridging`, `recoverable` and `recovered` are a swap's.
 */
export type WithdrawalPhase =
  | "submitting"
  | "l2_mined"
  | "awaiting_proven"
  | "finalizing_l1"
  | "swapping"
  | "bridging"
  | "recoverable"
  | "recovered"
  | "done"
  | "failed"

/**
 * What an in-flight withdrawal waits on, as front-core's `withdrawalWait` decides it. The app owns
 * the words for each.
 */
export interface WithdrawalWaiting {
  kind:
    | "proving"
    | "submitting"
    | "releasing"
    | "awaiting-relayer"
    | "awaiting-own-finalization"
    | "awaiting-swap"
    | "awaiting-own-swap"
    | "bridging"
    | "recoverable"
    | "failed"
  /** `releasing` to a bridge's destination chain. Absent for Ethereum. */
  chainName?: string
  /** `awaiting-relayer`: the user may send the release themselves. */
  selfFinalize?: boolean
  /** `awaiting-swap`: the user may run the swap themselves. */
  selfExecute?: boolean
  /** The token the released funds are swapped to before they reach the recipient. */
  swappedTo?: string
}

/**
 * A withdrawal's swap, as the web wallet's withdrawal detail shows it. `received` and `rate` come
 * from the quote the burn committed to: absent until the fee is known, and once it failed or was
 * recovered.
 */
export interface WithdrawalSwap {
  /** The coin the escrow swaps the DAI to. */
  coin: WithdrawCoin
  /**
   * What the recipient gets in `coin`: the swap's quote (`estimate`), a bridge's floor
   * (`minimum`), or what the bridge's fill paid (`paid`).
   */
  received?: EngineAmount & { as: "estimate" | "minimum" | "paid" }
  /** Units of `coin` per DAI swapped. */
  rate?: number
  /** The L1 transaction that ran the swap, and its page where the chain has an explorer. */
  tx?: { hash: string; url?: string }
}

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
      kind: "withdrawal"
      phase: WithdrawalPhase
      /** The withdrawal's badge, in front-core's words. Absent once it is paid. */
      label?: string
      /** Where the funds arrive: Ethereum by its chain id, else a bridge's destination chain. */
      chain: { id: number; name?: string }
      /** The L1 address the funds go to. */
      recipient: string
      /** The L1 transaction that paid the recipient, and its page where the chain has an explorer. */
      l1Tx?: { hash: string; url?: string }
      /** The burn paid one of this wallet's own deposit addresses, not a cash-out. */
      intent?: "registration" | "migration" | "backup"
      /** The name a burn to this wallet's registration address paid for. */
      registrationTag?: string
      /** The bridge filled it on the destination chain. */
      bridgeFilled?: true
      /** It pays the recipient another coin than DAI, through a swap on Ethereum. */
      swap?: WithdrawalSwap
      /** It waits longer than usual. It has not failed. */
      delayed?: true
      /** What it waits on. Absent once it is paid or recovered. */
      waiting?: WithdrawalWaiting
      /** Why it failed, in the words the web wallet shows for a failed withdrawal. */
      failure?: EngineFailure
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
