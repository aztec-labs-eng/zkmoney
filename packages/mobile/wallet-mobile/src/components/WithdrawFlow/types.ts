/**
 * Imperative handle exposed by <WithdrawFlowNative ref={...} />.
 *
 * The flow's internal state (step machine, sheet visibility, current
 * recipient) is owned by the component. Entry points on the parent tree
 * (WalletHistory, NewPayment) are event-driven, so an imperative ref is a
 * better fit than controlled props — parent just fires the method the
 * corresponding user action implies.
 */
export interface WithdrawFlowHandle {
  /**
   * Entry from WalletHistory's primary Withdraw button.
   * Pre-fills the recipient with the linked wallet's L1 address and marks
   * the provenance as `deposit-attested`. Skips the address-entry sheet and
   * jumps straight to the amount step.
   */
  openForLinkedWallet(params: { address: string; alias?: string }): void

  /**
   * Entry from WalletHistory's "Withdraw to a different address" secondary
   * link. Opens the address-entry sheet so the user can override the recipient
   * without leaving the linked-wallet context.
   */
  openToNewAddress(): void

  /**
   * Entry from NewPayment's "Send to L1 address" card. Opens the address-entry
   * sheet with the top-level flow's title/subtitle copy.
   */
  openSendToL1(): void

  /**
   * Triggered by the Retry-finalization button on a failed withdrawal bubble.
   * `handle` is the WalletHistory bubble's `retryHandle` — the authoritative
   * key into WithdrawalStorage (l2TxHash when mined, else localId).
   */
  retry(handle: string): void

  /**
   * Triggered by the "View on Etherscan" link on a done withdrawal bubble.
   * Resolves the explorer URL from the chain and opens it via Linking.
   */
  openExplorer(hash: string): void
}
