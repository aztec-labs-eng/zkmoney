import { copy as paymentCopy } from "../../logic/payment/payment.copy.ts"

/** `{amount}` is dollars and `{tag}` a tag with its @, or a withdrawal's short address. */
export const copy = {
  beat: { proving: paymentCopy.beat.proving, sending: "Sending…" },
  sent: "Sent to {tag}",
  sentBody: "On its way.",
  /** Five minutes passed with no block and no drop, and the page still watches the payment. */
  unconfirmed: "Your payment to {tag} is not confirmed yet. New payments wait until it does.",
  unconfirmedLink: "Your paylink is not confirmed yet. New payments wait until it does.",
  failed: "The payment didn't go through.",
  failedLink: "The paylink didn't go through.",
  failedBody: "Your money stays where it is.",
  /** A payment from a new account whose @tag hasn't reached the network, which no fee rail pays yet. */
  unregisteredBody: "Your @tag isn't registered yet. Add money to register it, then try again.",
  /** A payment the person queued, which a restart of the page or the app dropped before it went. */
  dropped: "Your {amount} payment to {tag} wasn't sent.",
  droppedLink: "Your {amount} paylink wasn't created.",
  droppedBody: "zk.money restarted before it could complete. Your money stays on your account.",
  tryAgain: "Try again",
  /**
   * A move to or from Savings, beyond the frames, which draw none. While it runs, it shows the move
   * sheet's words for it.
   */
  move: {
    running: "Moving {amount}",
    sent: { in: "On its way to Savings", out: "On its way to Wallet" },
    unconfirmed: "Your move is not confirmed yet. New payments wait until it does.",
    failed: "The move didn't go through.",
    dropped: "Your {amount} move wasn't made.",
  },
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
