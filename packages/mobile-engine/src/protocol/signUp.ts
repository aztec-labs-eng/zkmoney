/** Creating an account: the page draws its @tag, has the app create its passkey, opens it and claims the tag. */
import type { SignedInAccount } from "./account"

/**
 * Where a sign-up stands: `waiting` for the wallet to boot, `drawing` the account's @tag,
 * `creating` while the app's passkey sheet is up, `choosing` while the app offers a second key,
 * `adding` while the phone makes its phone key and the page seals the account's key to it,
 * `opening` the account in the PXE, then `claiming` its @tag, which the account's first deposit
 * registers.
 */
export type SignUpStep =
  | "waiting"
  | "drawing"
  | "creating"
  | "choosing"
  | "adding"
  | "opening"
  | "claiming"

/** The sign-up the page runs, from its request until its account opens or it fails. */
export interface EngineSignUp {
  step: SignUpStep
  /** When the step began, in ms since the epoch, by the phone's clock. */
  since: number
  /** The drawn @tag, without its @, once drawn. */
  tag?: string
  /** The sign-up's passkey, while the app offers a second key beside it. */
  passkey?: SignUpPasskey
}

/** What Account protection rates a sign-up's passkey on, as the web's sign-up card does. */
export interface SignUpPasskey {
  /** The password manager that holds it, when its answer named one. */
  manager?: string
  /** A security key holds it. */
  securityKey: boolean
  /** It lives on one device or key: its backup-eligible flag is false. */
  deviceBound: boolean
}

/** The app's answer at `choosing`: a phone key, or no second key. */
export type SecondKeyChoice = { action: "phoneKey" } | { action: "skip" }

export interface SignUpRequests {
  /**
   * Creates an account: draws its @tag, has the app create a passkey named for it, opens the
   * account and claims the tag. With `secondKey`, it waits at `choosing` once the passkey is made,
   * and the account opens with the key `signUpAction` adds beside it. A sign-up that failed goes on
   * from its last step, with the same tag, passkey and second key. Refused once an account has
   * signed in.
   */
  signUp: { params: { secondKey: true } | null; result: SignedInAccount }
  /**
   * Answers a sign-up at `choosing`. `phoneKey` has the app make a phone key and seals the
   * account's key to it, then the sign-up goes on; it fails with `aborted` when the person closed
   * the prompt, and the sign-up waits at `choosing` again. `skip` goes on with the passkey alone.
   */
  signUpAction: { params: SecondKeyChoice; result: null }
  /**
   * The app offered a sign-up, as its sheet opened. The page reports the start of the web's sign-up
   * funnel, once per page.
   */
  signUpOffered: { params: null; result: null }
}
