import type { UnlockMethod } from "../engineClient/engineClient.ts"

/** A payment's words that the payment notice and the pay sheet share, beside the activity's own. */
export const copy = {
  /** Whom a send pays, over its beat. `{amount}` is dollars and `{tag}` a tag with its @. */
  sending: "Sending {amount} to {tag}",
  /** Where a withdrawal pays, as `sending` names a send. `{address}` is the wallet it pays. */
  withdrawing: "Withdrawing {amount} to {address}",
  /** A paylink over its beat, as `sending` names a send. `{amount}` is dollars. */
  creating: "Creating a {amount} paylink",
  /** The row's status while the page proves the payment. */
  proving: "Proving privately",
  /** The row's time while the payment runs. */
  now: "Now",
  /** Once the phone ended the app's background time while the payment ran. */
  paused: "It paused while zk.money was in the background, and goes on now that it's open.",
  /** Each step, as the pay sheet, the claim sheet and the live notification say it. */
  beat: {
    /** While the page holds the payment until the last one is in a block. */
    landing: "Waiting for your last payment to land…",
    preparing: "Getting your payment ready…",
    passkey: "Confirm with your passkey",
    proving: "Making your payment private…",
    sending: "Sending to the network…",
  },
  // Proposed copy, pending review: the passkey's beat while the phone key asks, by how the phone
  // checks its owner.
  phoneKeyBeat: {
    faceID: "Confirm with Face ID",
    touchID: "Confirm with Touch ID",
    biometrics: "Confirm with fingerprint or face",
  } satisfies Record<UnlockMethod["kind"], string>,
  /** Android's notification while a deposit address is announced. */
  announcing: "Creating your deposit address",
  /**
   * The Live Activity iOS shows, and the notification Android shows, while a payment runs and the
   * person is away from the app: the work and its step. A send's title is `sending` instead, and a
   * withdrawal's `withdrawing`, with its amount and payee, and a paylink's `creating`, with its
   * amount, which the lock screen can show to anyone.
   */
  liveNotification: {
    title: {
      send: "Sending money",
      claimPaylink: "Claiming a paylink",
      cancelPaylink: "Canceling a paylink",
      withdraw: "Withdrawing money",
      moveSavings: "Moving money",
      /** Proposed copy, pending review. */
      investWithdraw: "Withdrawing from Investments",
    },
    /** A move's title by its direction, in place of `title.moveSavings` once the payment names one. */
    move: { in: "Adding to Savings", out: "Moving to Wallet" },
    /** How the payment ended, as Activity says it, once the node has it or it failed. */
    outcome: { sent: "Sent", failed: "Failed" },
    /**
     * In place of the step, once the app can no longer follow the payment while the person is away:
     * on iOS when nothing followed the proof, on Android when its notification's time ran out.
     */
    stalled: "Open zk.money to finish",
  },
}
