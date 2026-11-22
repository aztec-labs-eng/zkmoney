/** A payment's words that Wallet and the pay sheet share, beside the activity's own. */
export const copy = {
  /** Whom a send pays, over its beat. `{amount}` is dollars and `{tag}` a tag with its @. */
  sending: "Sending {amount} to {tag}",
  /** The row's status while the page proves the payment. */
  proving: "Proving privately",
  /** The row's time while the payment runs. */
  now: "Now",
  /** Why Send is off, `{tag}` with its @. */
  waiting: "Send opens again once your payment to {tag} is in a block.",
  waitingLink: "Send opens again once your paylink is in a block.",
  /** Why a pay sheet's button is off, on the send's sheet and the paylink's alike. */
  payWaiting: "You can pay again once your payment to {tag} is in a block.",
  payWaitingLink: "You can pay again once your paylink is in a block.",
  /** Once the phone ended the app's background time while the payment ran. */
  paused: "It paused while zk.money was in the background, and goes on now that it's open.",
}
