/** Proposed: a typed send or withdrawal to a saved Ethereum wallet. `{name}` is its name. */
export const copy = {
  sendToL1Wallet: "Send {amount} to {name}",
  withdrawToL1Wallet: "Withdraw {amount} to {name}",
  /** The cross that empties the field. */
  clear: "Clear",
  /** The field's placeholder, which says it finds and sends. It is all a screen reader reads of it. */
  placeholder: "Search or send",
  /**
   * What the empty field shows in turn after its placeholder, as typed. `{tag}` is the contact last
   * paid, `{name}` a saved wallet's name.
   */
  examples: {
    send: "send 10 to @{tag}",
    /** With no contact yet, the tag is left to the person. */
    sendAnyone: "send 10 to @…",
    /** Proposed: a typed request, which makes a request link. */
    request: "request 20",
    withdraw: "withdraw 20 to {name}",
    /** Proposed: with saved wallets but none with a name to type. It lists them all. */
    withdrawAny: "withdraw 20",
    /** Proposed: finds the contact. */
    person: "@{tag}",
    /** Proposed: a setting's words, which find Settings. */
    setting: "hide balance",
  },
}
