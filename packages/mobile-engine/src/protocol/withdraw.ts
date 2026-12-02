/** Sending the account's funds to an Ethereum address: a withdrawal. */

/** An Ethereum address, as the person typed or pasted it. */
export interface WithdrawTo {
  address: string
}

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
    }

export interface WithdrawRequests {
  /** Reads the fee and the account's earlier withdrawals. It sends nothing. */
  quoteWithdrawal: { params: WithdrawTo; result: WithdrawQuote }
}
