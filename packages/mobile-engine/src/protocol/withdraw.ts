/** Withdrawing to an Ethereum address, or across a bridge to another chain. */
import type { EngineFailure } from "../protocol"
import type { ScreenVerdict } from "./recipient"

export type WithdrawStep = "etherfi" | "address" | "amount" | "gas" | "review" | "status"

/** What a withdrawal lands as. */
export type WithdrawCoin = "DAI" | "USDC" | "USDT" | "ETH"

/** The routes this network offers besides a typed Ethereum address, which every network takes. */
export interface WithdrawMethods {
  /**
   * A fresh address can be offered: the network runs a swap stack, and its Oxide deployment names
   * every contract a fresh-address withdrawal reads.
   */
  fresh: boolean
  /** The chains a withdrawal can bridge to: the features document's Across chains for the token. */
  bridge: { chainId: number; name: string }[]
}

/** Where the flow opens. */
export interface WithdrawEntry {
  recipient?: string
  name?: string
  /** A bridge chain to start on, with its first coin. */
  startChainId?: number
  /** Opens on the amount, `recipient` already chosen. */
  atAmount?: boolean
}

/** What the user did in the flow. Amounts are base units as decimal text. */
export type WithdrawFlowEvent =
  | { type: "go"; step: WithdrawStep }
  | { type: "back" }
  | { type: "choose"; recipient: string; name?: string; then?: WithdrawStep }
  /** The amount field's text, as the user stopped typing it, in From or To. */
  | { type: "typed"; text: string; side: "from" | "to" }
  | { type: "max" }
  | { type: "route"; chainId: number; coin: WithdrawCoin }
  /** DAI that lands as ETH for gas. */
  | { type: "gas"; atomic: string }
  /** Faster burns with the speed quote's tip, which the fee carries. */
  | { type: "speed"; speed: "standard" | "faster" }
  | { type: "review" }
  /** From a failed status, back to the amount. */
  | { type: "retry" }

/**
 * Why the figures fall short: `no-swaps`, the coin picked is one this network can't swap to, so
 * the flow withdraws DAI; `quote-failed`, the route's quote could not be read; `fee-moved`, past
 * the amount step the fee grew over a typed From.
 */
export type WithdrawNotice = "no-swaps" | "quote-failed" | "fee-moved"

/** Faster or Standard, past the address. */
export interface WithdrawSpeedView {
  /** The first speed quote is out: both speeds show as checking. */
  loading: boolean
  /**
   * Until Ethereum releases the withdrawal at Standard speed. Absent while loading, and when a quote
   * fails or ages out.
   */
  standardEtaSeconds?: number
  /**
   * Faster: the prover tip, in DAI base units as decimal text, and the seconds until release with
   * it. Absent when the quote offers no tip, so only Standard can be picked.
   */
  offer?: { tipAtomic: string; tippedEtaSeconds: number }
  /**
   * The tip saves under a minute wherever the burn lands: Faster shows as picked at no tip, and
   * neither speed can be picked.
   */
  settled: boolean
  /**
   * The speed that shows as picked and that the burn runs at: Faster whenever an offer stands, until
   * the user picks Standard.
   */
  chosen: "standard" | "faster"
}

/** What the flow's figures come to. Amounts are DAI base units as decimal text. */
export interface WithdrawView {
  /** The route the flow resolved: a coin the chain does not land falls back to its first. */
  chainId: number
  coin: WithdrawCoin
  /** The coins `chainId` lands. */
  coins: WithdrawCoin[]
  /** The decimals To is typed in. */
  toDecimals: number
  /** The route offers the gas step. */
  gasStep: boolean
  /** The gas the gas step starts on. */
  defaultGasAtomic: string
  /** From: what leaves before any gas. Absent until an amount is typed. */
  fundsAtomic?: string
  /** The whole burn: From and the gas share. */
  burnAtomic?: string
  /** The most that can leave. Absent until this launch reads the balance. */
  maxAtomic?: string
  canMax: boolean
  /** The burn is over the per-withdrawal limit, the portal's cap, or a limit with no valuation. */
  limit?: "public" | "protocol" | "valuation"
  /** The burn is over the balance. */
  overspent: boolean
  /**
   * The whole fee, which comes out of From. While `pricing`, the last fee the route priced. Absent
   * until the route is priced.
   */
  feeAtomic?: string
  /** A new amount, gas share or tip is being priced, so the figures can still move. */
  pricing: boolean
  /** What lands, in To's decimals: From less the fee for DAI, a swap's estimate for another coin. */
  receivedAtomic?: string
  /**
   * About how many minutes until Ethereum releases the withdrawal, at the speed the burn runs at:
   * front-core's estimate of where the burn lands, from how long this phone's recent burns took.
   * Absent on the address step, until the first quote answers, and when a quote fails.
   */
  etaMinutes?: number
  /** Absent on the address step. */
  speed?: WithdrawSpeedView
  notice?: WithdrawNotice
  /** The fee moved since the review opened: the review shows the new figures. */
  feeChanged: boolean
  /**
   * What `withdraw` can't send yet, so the review can't be confirmed: `fees`, nothing pays a burn's
   * fee on this network (mainnet); `swap`, any route but DAI straight to Ethereum.
   */
  unsendable?: "fees" | "swap"
  /** The review can be confirmed. It waits for the first ETA quote, which gives up after a minute. */
  valid: boolean
}

/** Where a confirmed burn is: building, at the passkey sheet, proving, then with the node. */
export type WithdrawBeat = "preparing" | "signing" | "proving" | "sent"

export interface WithdrawFlowState {
  flowId: string
  /**
   * Raised on every change to the flow. An event's reply and a state post reach the app by
   * different routes, so the app keeps whichever of the two carries the higher revision.
   */
  revision: number
  step: WithdrawStep
  /** The steps `back` goes through, `step` last. */
  history: WithdrawStep[]
  recipient?: {
    address: string
    name?: string
    /**
     * Its screening, on the chain the withdrawal lands on. Only `compliant` lets the review be
     * confirmed, and the burn screens it again.
     */
    screening: ScreenVerdict | { status: "screening" }
  }
  amount: { text: string; side: "from" | "to"; maxed: boolean }
  /** The chain and coin the user picked. */
  route: { chainId: number; coin: WithdrawCoin }
  /** The gas the user picked. */
  gasAtomic: string
  speed?: "standard" | "faster"
  /** Why the last burn failed. */
  failure?: EngineFailure
  /** The flow's burn, from `withdraw` until the burn is in a block or has failed. */
  beat?: WithdrawBeat
  /** The burn's withdrawal record, once the node has the burn. */
  localId?: string
  view: WithdrawView
}

export interface EngineWithdraw {
  methods: WithdrawMethods
  /** The open flow, from `withdrawOpen` until `withdrawClose`. */
  flow?: WithdrawFlowState
}

export interface WithdrawRequests {
  /** Opens the flow at `entry`, in place of one already open. It sends nothing. */
  withdrawOpen: { params: { entry: WithdrawEntry }; result: { flowId: string } }
  /** Moves the open flow. The reply is the flow after the event, as the state will show it. */
  withdrawEvent: {
    params: { flowId: string; event: WithdrawFlowEvent }
    result: WithdrawFlowState
  }
  /**
   * Burns the plan the flow's review shows, which must be one it can confirm, while no other
   * transaction runs. The app signs it, and the reply comes once the node has the burn; the flow's
   * `beat` follows it to its block. A closed passkey sheet replies `aborted` and sends nothing.
   */
  withdraw: { params: { flowId: string }; result: { localId: string; txHash?: string } }
  /**
   * Closes the flow. Closing while its burn builds cancels the burn, and `withdraw` replies
   * `aborted`; once the proof starts, the burn goes on. A flow already closed stays closed.
   */
  withdrawClose: { params: { flowId: string }; result: null }
}
