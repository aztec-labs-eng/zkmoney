/** Proposed: a typed send or withdrawal to a saved Ethereum wallet. `{name}` is its name. */
export const copy = {
  sendToL1Wallet: "Send {amount} to {name}",
  withdrawToL1Wallet: "Withdraw {amount} to {name}",
  /** The cross that empties the field. */
  clear: "Clear",
  /** Proposed: the field's placeholder, which says it finds and sends. */
  placeholder: "Search or send",
  /** Proposed: over the commands the empty search offers to type. */
  tryTyping: "Try typing",
  /** Proposed: what VoiceOver reads after an example. A tap types it, and sends nothing. */
  exampleHint: "Types it into the search",
  /** Proposed: the commands, as typed. `{tag}` is the contact last paid, `{name}` a saved wallet's name. */
  examples: {
    send: "send 10 to @{tag}",
    /** With no contact yet, the chip types up to the @ and leaves the tag to the person. */
    sendAnyone: { label: "send 10 to @…", typed: "send 10 to @" },
    withdraw: "withdraw 20 to {name}",
  },
}
