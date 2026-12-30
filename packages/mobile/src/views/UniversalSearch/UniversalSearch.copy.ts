/** Proposed: a typed send or withdrawal to a saved Ethereum wallet. `{name}` is its name. */
export const copy = {
  sendToL1Wallet: "Send {amount} to {name}",
  withdrawToL1Wallet: "Withdraw {amount} to {name}",
  /** Proposed: a typed withdrawal without an amount, which the pay sheet asks for next. */
  withdrawTo: "Withdraw to {name}",
  /** Proposed: a pasted paylink, which opens its claim sheet. */
  paylink: "View paylink",
  /** Proposed: a pasted split link, which opens its sheet. */
  split: "View split",
  /** The cross that empties the field. */
  clear: "Clear",
  /** The field's placeholder, which says it finds and sends. It is all a screen reader reads of it. */
  placeholder: "Search or send",
  /** Proposed: over the actions the empty search dock suggests, each with words that start it. */
  suggested: "Suggested",
  /**
   * What the empty field shows in turn after its placeholder, as typed. `{tag}` is the contact last
   * paid, `{name}` a saved wallet's name.
   */
  examples: {
    send: "send 10 to @{tag}",
    /** With no contact yet, the tag is left to the person. */
    sendAnyone: "send 10 to @…",
    /** A typed request, which makes a request link. */
    request: "request 20",
    withdraw: "withdraw 20 to {name}",
    /** With saved wallets but none with a name to type. It lists them all. */
    withdrawAny: "withdraw 20",
    /** Finds the contact. */
    person: "@{tag}",
    /** A setting's words, which find Settings. */
    setting: "hide balance",
    /** A token Add money lists, which opens its deposit address. */
    deposit: "deposit usdc",
    /** A typed move to Savings, which opens Add to Savings with its amount. */
    addToSavings: "add 50 to savings",
    /** The coin an investing asset takes, as "deposit eth", which opens its deposit address. */
    depositCoin: "deposit {coin}",
  },
}
