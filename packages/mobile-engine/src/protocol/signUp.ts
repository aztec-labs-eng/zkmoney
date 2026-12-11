/** Creating an account: the page draws its @tag, has the app create its passkey, opens it and claims the tag. */
import type { SignedInAccount } from "./account"

/**
 * Where a sign-up stands: `waiting` for the wallet to boot, `drawing` the account's @tag,
 * `creating` while the app's passkey sheet is up, `opening` the account in the PXE, then `claiming`
 * its @tag, which the account's first deposit registers. A sign-up from a paylink is `proving` the
 * link's golden ticket inside its claim, before the tag is asked for.
 */
export type SignUpStep = "waiting" | "drawing" | "creating" | "opening" | "proving" | "claiming"

/**
 * Whether a typed @tag can be a new account's: `invalid` when it isn't a tag at all, `taken` when
 * another account holds or reserved it, `blocked` when the claim server refuses it, and `unknown`
 * when the check failed.
 */
export type TagStatus = "available" | "taken" | "blocked" | "invalid" | "unknown"

/** The sign-up the page runs, from its request until its account opens or it fails. */
export interface EngineSignUp {
  step: SignUpStep
  /** When the step began, in ms since the epoch, by the phone's clock. */
  since: number
  /** The account's @tag, without its @: the drawn one, or the one the person picked. */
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
   * `tag` is the @tag the person picked over the drawn one, which only a golden ticket's sign-up
   * takes: the ticket pays for any free tag. It counts until the passkey is made for a tag.
   */
  signUp: { params: { link?: string; tag?: string } | null; result: SignedInAccount }
  /** Draws the sign-up's @tag ahead of it, once per page: the tag a tag step starts on. */
  signUpTag: { params: null; result: { tag: string } }
  /** Asks the claim server whether `tag` can be a new account's @tag. */
  checkTag: { params: { tag: string }; result: { status: TagStatus } }
  /**
   * The app offered a sign-up, as its sheet opened. The page reports the start of the web's sign-up
   * funnel, once per page.
   */
  signUpOffered: { params: null; result: null }
}
