import { copy as claim } from "../ClaimSheet/ClaimSheet.copy"

// The confirmation is the Content System's destructive dialog.

/** `{amount}` is dollars, such as `$20.00`. */
export const copy = {
  /** The confirmation's head, as the Content System's destructive dialog asks it. */
  title: "Cancel this paylink?",
  body: "The {amount} goes back to your balance and the link stops working.",
  keep: "Keep link",
  cancel: "Cancel link",
  /** While the cancel runs, as a claim's sheet says it. */
  beat: claim.beat,
  cancelled: {
    title: "Paylink cancelled",
    body: "{amount} is back in your balance.",
    done: "Done",
  },
  /** The link's money had moved already, so the cancel moved nothing. */
  spent: {
    title: "Already claimed",
    body: "Someone claimed this paylink, or it was cancelled already. No money moved.",
  },
  /** The chain's time left the cancel window before the cancel landed. */
  windowClosed: {
    title: "Too late to cancel",
    body: "The time to cancel this paylink has ended. No money moved.",
  },
  failed: {
    title: "Couldn't cancel paylink",
    /** After why it failed, in the app's words for the failure, or "Something went wrong." */
    body: "No money moved.",
    retry: "Try again",
    /** Where a payment's words for a failure don't fit a cancel. */
    byCode: {
      "tx.failed": "The cancel didn't go through.",
      "sponsorship.feesTooHigh": "Network fees are too high right now.",
      // Proposed copy, pending review: the page that loads next may restore the cancel, so this
      // takes no `body`.
      "wallet.lost":
        "zk.money restarted before the cancel finished, so it may still go through. Check Activity before you try again.",
    },
  },
  close: "Close",
}
