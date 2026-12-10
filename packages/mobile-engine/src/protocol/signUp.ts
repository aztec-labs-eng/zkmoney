/** Creating an account: the page draws its @tag, has the app create its passkey, opens it and claims the tag. */
import type { SignedInAccount } from "./account"

/**
 * Where a sign-up stands: `waiting` for the wallet to boot, `drawing` the account's @tag,
 * `creating` while the app's passkey sheet is up, `opening` the account in the PXE, then `claiming`
 * its @tag, which the account's first deposit registers. A sign-up from a paylink is `proving` the
 * link's golden ticket inside its claim, before the tag is asked for.
 */
export type SignUpStep = "waiting" | "drawing" | "creating" | "opening" | "proving" | "claiming"

/** The sign-up the page runs, from its request until its account opens or it fails. */
export interface EngineSignUp {
  step: SignUpStep
  /** When the step began, in ms since the epoch, by the phone's clock. */
  since: number
  /** The drawn @tag, without its @, once drawn. */
  tag?: string
}

export interface SignUpRequests {
  /**
   * Creates an account: draws its @tag, has the app create a passkey named for it, opens the
   * account and claims the tag. A sign-up that failed goes on from its last step, with the same tag
   * and passkey. Refused once an account has signed in. `link` is the shown paylink's id while its
   * `signUp` offers `ticket`, `paid` or `none`. A link that pays for the @tag, its ticket or the
   * tag's own price, is bound to the account, and the account's claim of the link pays the
   * registration. With `none` the sign-up is as without a link, and the link is claimed after.
   */
  signUp: { params: { link?: string } | null; result: SignedInAccount }
  /**
   * The app offered a sign-up, as its sheet opened. The page reports the start of the web's sign-up
   * funnel, once per page.
   */
  signUpOffered: { params: null; result: null }
}
