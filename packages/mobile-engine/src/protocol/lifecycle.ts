/** Leaving the app: what the app says about itself, and the page's work that iOS would pause. */

/** A payment the page runs, which iOS would pause with the app. */
export type BusyWork =
  | "send"
  | "createPaylink"
  | "claimPaylink"
  | "cancelPaylink"
  | "withdraw"
  | "moveSavings"

/**
 * The page's work that iOS would pause with the app: a payment, the publish that a request link's
 * first hand-out starts, a new split's save and publish, or the message that asks a contact for
 * funds or declines their request.
 */
export type HeldWork = BusyWork | "shareRequestLink" | "createSplit" | "postRequest"

/**
 * The work the page runs now that iOS would pause with the app, so a screen asks the person to keep
 * the app open (internal-docs/mobile/README.md, "Leaving the app").
 */
export interface EngineBusy {
  /** In the order it started. */
  work: HeldWork[]
  /** iOS ended the app's background time while some of it ran, so it paused until the app returned. */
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
