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

/** A withdrawal of `amount` to `address` that arrives as `coin`. */
export interface WithdrawArrivalAsk extends WithdrawTo {
  /** Decimal text in whole tokens, as the pay sheet holds it. */
  amount: string
  coin: WithdrawCoin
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
