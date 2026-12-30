export const copy = {
  title: "Send to a wallet address",
  back: "Back",
  /** The field's label, over it. */
  field: "Wallet address",
  paste: "Paste",
  clear: "Clear",
  /** Beyond the design. */
  invalid: "Enter a wallet address",
  /** A saved wallet's line, where search lists it. */
  l1Wallet: "{network} wallet",
  l1Wallets: "Saved wallets",
  private: "Your side stays private",
  /** An Ethereum address nobody used yet, which the account never paid. */
  fresh: "Fresh address",
  firstTime: "First time sending here. Check the address before you send.",
  /**
   * When the network fee to the address can't be read: `offline` when the network didn't answer.
   * The pay sheet says the same, unless a bridge couldn't price the withdrawal.
   */
  feeFailed: {
    offline: "Can't get the network fee. Check your connection, then try again.",
    other: "Can't get the network fee. Try again in a moment.",
  },
  send: "Send",
}
