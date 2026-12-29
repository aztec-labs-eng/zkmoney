import { copy as paymentCopy } from "../../logic/payment/payment.copy.ts"

/**
 * `{amount}` is dollars, or an Invest withdrawal's units, as `0.02 ETH`. `{tag}` is a tag with its
 * @, or a withdrawal's short address.
 */
export const copy = {
  beat: { proving: paymentCopy.beat.proving, sending: "Sending…" },
  sent: "Sent to {tag}",
  sentBody: "On its way.",
  /**
   * Five minutes passed with no block and no drop, and the page still watches the payment: Paper's
   * M8.1, an amber tile.
   */
  unconfirmed: {
    title: "Not confirmed yet",
    to: "Your {amount} to {tag} is still on its way. New payments wait for it.",
    link: "Your {amount} paylink is still on its way. New payments wait for it.",
  },
  /**
   * Wallet's red tile on a payment that failed, Paper's M1.3, which opens its outcome. Its title is
   * the outcome's tile's.
   */
  failed: {
    to: "Your {amount} to {tag} didn't go through.",
    link: "Your {amount} paylink didn't go through.",
  },
  /**
   * The red tile's words when zk.money closed before the payment went out, Paper's M2.1: the page
   * or the app ended while it proved, or a restart dropped it from the queue.
   */
  closed: {
    to: "zk.money closed before your {amount} to {tag} went out.",
    link: "zk.money closed before your {amount} paylink was created.",
  },
  /** A payment from a new account whose @tag hasn't reached the network, which no fee rail pays yet. */
  unregisteredBody: "Your @tag isn't registered yet. Add money to register it, then try again.",
  tryAgain: "Try again",
  /** Opens Activity, under a move that may have gone through. */
  checkActivity: "Check Activity",
  /**
   * A move to or from Savings. Its red tile is titled "Money not moved", as Paper's table says, and
   * opens M5.1's outcome once Activity lists the move. While it runs, it shows the move sheet's
   * words for it.
   */
  move: {
    running: "Moving {amount}",
    sent: { in: "On its way to Savings", out: "On its way to Wallet" },
    unconfirmed: "Your {amount} move is still on its way. New payments wait for it.",
    failed: "Your {amount} move didn't go through.",
    closed: "zk.money closed before your {amount} move was made.",
  },
  /** A paylink's claim. `{tag}` is its sender, with the @. `failed` is Paper's M6.1 tile. */
  claim: {
    running: "Claiming {amount} from {tag}",
    runningNoTag: "Claiming {amount}",
    received: "Received {amount} from {tag}",
    receivedNoTag: "Received {amount}",
    unconfirmed: "Your {amount} claim is still on its way. New payments wait for it.",
    failed: "Your {amount} from {tag} is still in the paylink.",
    failedNoTag: "Your {amount} is still in the paylink.",
  },
}
