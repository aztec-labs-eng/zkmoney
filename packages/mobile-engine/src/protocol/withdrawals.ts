/** The account's withdrawals, which its activity lists. */

export interface WithdrawalRequests {
  /**
   * Checks the account's withdrawals on chain now, ahead of the tracker's next pass, as the web
   * wallet's "Check again" does. It replies once the pass ends, and refuses a hash that no
   * withdrawal of the account's burned in.
   */
  checkAgain: { params: { l2TxHash: string }; result: null }
}
