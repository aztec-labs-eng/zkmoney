/** A payment's words that Wallet and the pay sheet share, beside the activity's own. */
export const copy = {
  /** Whom a send pays, over its beat. `{amount}` is dollars and `{tag}` a tag with its @. */
  sending: "Sending {amount} to {tag}",
  /** The row's status while the page proves the payment. */
  proving: "Proving privately",
  /** The row's time while the payment runs. */
  now: "Now",
  /** Once the phone ended the app's background time while the payment ran. */
  paused: "It paused while zk.money was in the background, and goes on now that it's open.",
}
