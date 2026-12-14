/** Sending the account's funds to an Ethereum address: a withdrawal. */

/** An Ethereum address, as the person typed or pasted it. */
export interface WithdrawTo {
  address: string
}

/**
 * What a withdrawal to Ethereum arrives as: DAI as the account holds it, or USDC or USDT, which the
 * deployment's stablecoin withdrawal executor swaps it into on release.
 */
export type WithdrawCoin = "DAI" | "USDC" | "USDT"

/**
 * What a withdrawal to an address costs, and whether the account sent there before. Not `valid`
 * when the address fails its checksum.
 */
export type WithdrawQuote =
  | { valid: false }
  | {
      valid: true
      /** The relayer's fee, taken out of the amount. Whole base units as decimal text. */
      fee: string
      /** No earlier withdrawal of the account went to the address. */
      firstTime: boolean
      /**
       * What the address can receive, the default first. DAI alone where the deployment swaps
       * nothing. An ether.fi Cash address gets USDC and USDT alone, the only coins ether.fi credits,
       * so none where the deployment swaps nothing.
       */
      coins: WithdrawCoin[]
      /** The address is an ether.fi Cash account. */
      etherfi?: true
    }

/**
 * The faster withdrawal option as the page last quoted it, matching front-core's `shownOffer` and
 * `fasterIsWorthIt`. The page polls while the app subscribes to `fasterOffer`.
 */
export interface WithdrawSpeedOffer {
  /** The first quote is still being worked out, or the last one went stale. */
  loading: boolean
  /** Standard exit's ETA in seconds from now, when known even with no fast offer. */
  standardEtaSeconds?: number
  /** The fast exit offer, when a non-zero tip is offered and the burn won't miss the tip cutoff. */
  faster?: {
    /** Prover tip in DAI base units as decimal text, taken out of the withdrawal amount. */
    proverTip: string
    /** Fast exit's ETA in seconds from now. */
    etaSeconds: number
    /** True when no tip would save enough time: already as fast as it can be, so no tip is paid. */
    settled: boolean
    /** The ETAs come from recent L1 proofs, so a prover is known to act on tips. */
    measured: boolean
  }
}

/** A withdrawal of `amount` to `address` that arrives as `coin`. */
export interface WithdrawArrivalAsk extends WithdrawTo {
  /** Decimal text in whole tokens, as the pay sheet holds it. */
  amount: string
  coin: WithdrawCoin
  /** Optional prover tip for a fast exit, in DAI base units as decimal text. */
  proverTip?: string
}

/**
 * What a withdrawal would deliver now, in `coin`'s base units as decimal text, with its decimals.
 * Null when the amount does not cover the fee.
 */
export type WithdrawArrival = { atomic: string; decimals: number } | null

export interface WithdrawRequests {
  /** Says the Withdraw page opened, which the page reports as the web's Withdraw page does. */
  withdrawOpened: { params: null; result: null }
  /** Reads the fee, the coins the address takes, and the account's earlier withdrawals. It sends nothing. */
  quoteWithdrawal: { params: WithdrawTo; result: WithdrawQuote }
  /** Prices what a swapped withdrawal delivers, as the web's withdrawal does. It sends nothing. */
  quoteWithdrawalArrival: { params: WithdrawArrivalAsk; result: WithdrawArrival }
}
