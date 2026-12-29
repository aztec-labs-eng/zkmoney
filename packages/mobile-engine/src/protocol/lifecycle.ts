/** Leaving the app: what the app says about itself, and the page's work that iOS would pause. */

/** A payment the page runs, which iOS would pause with the app. */
export type BusyWork =
  | "send"
  | "createPaylink"
  | "claimPaylink"
  | "cancelPaylink"
  | "withdraw"
  | "investWithdraw"
  | "moveSavings"

/**
 * The page's work that iOS would pause with the app: a payment, the publish that a request link's
 * first hand-out starts, the broadcast that tells the relayer of a deposit address Add money or
 * an Investments deposit waits to show, or a new split's save and publish.
 */
export type HeldWork = BusyWork | "shareRequestLink" | "depositAddress" | "createSplit"

/**
 * The work the page runs now that iOS would pause with the app, so a screen asks the person to keep
 * the app open (internal-docs/mobile/README.md, "Leaving the app").
 */
export interface EngineBusy {
  /** In the order it started. */
  work: HeldWork[]
  /**
   * iOS ended the app's background time while a payment ran, so it paused until the app returned.
   * Other work that paused isn't the payment's to say, so it never sets this.
   */
  interrupted?: true
}

/** What the app tells the page about itself, through the page's `lifecycle` entry. */
export type AppEvent =
  /** The app returned to the foreground. */
  | "foreground"
  /** The app left the foreground. iOS suspends it, and the page with it, soon after. */
  | "background"
  /** iOS ended the background time the app held for the page's work. */
  | "expired"
