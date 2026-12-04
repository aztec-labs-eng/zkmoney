/** Sending the account's funds to an Ethereum address: a withdrawal, on Ethereum or another chain. */

/** An Ethereum address, as the person typed or pasted it, and the chain the funds land on. */
export interface WithdrawTo {
  address: string
  /** A chain from `withdrawNetworks`, which Across carries the funds to. Absent, Ethereum. */
  chainId?: number
}

/** A chain beside Ethereum that a withdrawal can land on, and the coin that lands there. */
export interface WithdrawNetwork {
  chainId: number
  name: string
  /** USDC where Across delivers it there, else USDT. */
  symbol: string
}

/**
 * What a withdrawal to an address costs, and whether the account sent there before. Not `valid`
 * when the address fails its checksum. A withdrawal to another chain is priced for its `amount`.
 */
export type WithdrawQuote =
  | { valid: false }
  | {
      valid: true
      /**
       * What the withdrawal takes out of the amount, in whole base units as decimal text: the
       * relayer's fee, and on another chain the bridge's fees and the swap's slippage too. Another
       * chain's is absent until the amount clears `minimum`.
       */
      fee?: string
      /** No earlier withdrawal of the account went to the address. */
      firstTime: boolean
      /** On another chain, the least that lands there. */
      lands?: { atomic: string; decimals: number; symbol: string }
      /** On another chain, the amount is too small: the least that clears, in base units. */
      minimum?: string
    }

export interface WithdrawRequests {
  /** Reads the fee and the account's earlier withdrawals. It sends nothing. */
  quoteWithdrawal: { params: WithdrawTo & { amount?: string }; result: WithdrawQuote }
  /** The chains beside Ethereum the account's withdrawals can land on. It sends nothing. */
  withdrawNetworks: { params: null; result: WithdrawNetwork[] }
}
