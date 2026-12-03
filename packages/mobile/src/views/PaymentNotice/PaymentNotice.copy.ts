/** `{amount}` is dollars and `{tag}` a tag with its @, or a withdrawal's short address. */
export const copy = {
  beat: { proving: "Proving privately…", sending: "Sending…" },
  sent: "Sent to {tag}",
  sentBody: "On its way.",
  /** Five minutes passed with no block and no drop, and the page still watches the payment. */
  unconfirmed: "Your payment to {tag} is not confirmed yet. New payments wait until it does.",
  unconfirmedLink: "Your paylink is not confirmed yet. New payments wait until it does.",
  failed: "The payment didn't go through.",
  failedLink: "The paylink didn't go through.",
  failedBody: "Your money stays where it is.",
  /** A payment the person queued, which a restart of the page or the app dropped before it went. */
  dropped: "Your {amount} payment to {tag} wasn't sent.",
  droppedLink: "Your {amount} paylink wasn't created.",
  droppedBody: "zk.money restarted before it could complete. Your money stays on your account.",
  tryAgain: "Try again",
  /** A paylink's claim. `{tag}` is its sender, with the @. */
  claim: {
    running: "Claiming {amount} from {tag}",
    runningNoTag: "Claiming {amount}",
    received: "Received {amount} from {tag}",
    receivedNoTag: "Received {amount}",
    unconfirmed: "Your {amount} claim is not confirmed yet. New payments wait until it does.",
    failed: "The claim didn't go through.",
    failedBody: "The money is still in the paylink.",
  },
}
