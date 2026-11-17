/** Moving funds between Main and a Savings vault, or out of one vault into another. */

export type MoveDirection = "in" | "out"

/** The sheet's steps: the amount, the vault picker, the review, and the move running. */
export type MoveStep = "amount" | "vault" | "confirm" | "working"

/** Where the flow opens. */
export interface MoveEntry {
  direction: MoveDirection
  /** The vault the move goes through, picked from its details. One of `EngineSavings.lines`. */
  holdingId?: string
}

/** What the user did in the flow. The flow sends nothing. */
export type MoveFlowEvent =
  | { type: "go"; step: Exclude<MoveStep, "working"> }
  /** The amount field's text, in dollars. */
  | { type: "typed"; text: string }
  /** MAX: the field takes what the source holds, to the cent, and follows it while it holds. */
  | { type: "max" }
  /** The vault the move goes through, one of `view.choices`. The figure shown stays. */
  | { type: "source"; holdingId: string }
  /** The vault a move out switches into, one of `view.destinations`; Main without one. */
  | { type: "destination"; holdingId?: string }
  /** Accepts the terms of `view.termsId`, or takes the acceptance back. */
  | { type: "terms"; accepted: boolean }

/** A quote of the move. Amounts are dollars at `EngineSavings.decimals`, as decimal text. */
export interface MoveQuoteFigures {
  /** What leaves the source. */
  valueAtomic: string
  /** What lands. */
  netAtomic: string
  /** What the move costs: `valueAtomic` less `netAtomic`. */
  feeAtomic: string
  /** The withdrawal executor's part of the fee. */
  protocolFeeAtomic: string
}

/** What the flow's figures come to. Amounts are dollars at `EngineSavings.decimals`, as decimal text. */
export interface MoveView {
  /** Out for an account whose lines take no move in, however the flow opened. */
  direction: MoveDirection
  /** The vault the move goes through. Absent when none can take it. */
  holdingId?: string
  /** The vaults the move can go through. */
  choices: string[]
  /** The vaults a move out of `holdingId` can switch into. */
  destinations: string[]
  /** The vault a move out switches into. */
  intoId?: string
  /** The vault whose terms the move accepts: the one the funds go into. */
  termsId?: string
  /** What the source holds. Absent until read. */
  availableAtomic?: string
  /** MAX's text. Absent while there is nothing to move. */
  maxAmount?: string
  /** The amount field's text: MAX's while it holds. */
  text: string
  /** The limit the move breaks, which MAX resolves. */
  limit?: "public" | "protocol" | "valuation"
  /**
   * The one problem the amount step shows: no terms for the vault, more than the vault or Main
   * holds, a fee Main cannot cover, or `entry`, the typed figure's own.
   */
  problem?: "noTerms" | "overVault" | "overspent" | "feeOverspent" | "entry"
  /** A quote of the current figure is out. */
  quoting: boolean
  /** The current figure's quote. */
  quote?: MoveQuoteFigures
  /** The quote refused the figure: its tips, in dollars, are more than the move. */
  quoteRefused?: { feeAtomic?: string }
  /** The years a move in takes to earn back its fee, and whether that is past a year. */
  payback?: number
  slowPayback: boolean
  /** How long the move takes, door to door. Absent while the page reads no move timing. */
  eta?: { seconds: number; remaining: boolean }
  /** The terms of `termsId` are not yet accepted. */
  termsNeeded: boolean
  /** The review can be confirmed: its quote is in and passes every check. */
  valid: boolean
}

export interface MoveFlowState {
  flowId: string
  /**
   * Raised on every change to the flow. An event's reply and a state post reach the app by
   * different routes, so the app keeps whichever of the two carries the higher revision.
   */
  revision: number
  step: MoveStep
  amount: { text: string; maxed: boolean }
  view: MoveView
}

export interface EngineMove {
  /** The open flow, from `moveOpen` until `moveClose`. */
  flow: MoveFlowState
}

export interface MoveRequests {
  /**
   * Opens the flow at `entry`, in place of one already open, once the account's Savings are read.
   * It sends nothing.
   */
  moveOpen: { params: { entry: MoveEntry }; result: { flowId: string } }
  /** Moves the open flow. The reply is the flow after the event, as the state will show it. */
  moveEvent: { params: { flowId: string; event: MoveFlowEvent }; result: MoveFlowState }
  /** Closes the flow, dropping a quote still out. A flow already closed stays closed. */
  moveClose: { params: { flowId: string }; result: null }
}
