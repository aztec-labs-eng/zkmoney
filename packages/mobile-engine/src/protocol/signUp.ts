/** Creating an account: the page draws its @tag, has the app create its passkey, opens it and claims the tag. */
import type { EnteredAccount } from "./account"
import type { BackupPlace } from "./passkeyCreation"

/**
 * Where a sign-up stands: `waiting` for the wallet to boot, `drawing` the account's @tag,
 * `creating` while the app's passkey sheet is up, `choosing` while the app offers a second key,
 * `adding` while the phone makes its phone key or a backup passkey is created, and the page seals
 * the account's key to it,
 * `opening` the account in the PXE, then `claiming` its @tag, which the account's first deposit
 * registers. A sign-up from a paylink is `proving` the link's golden ticket inside its claim, before
 * the tag is asked for.
 */
export type SignUpStep =
  | "waiting"
  | "drawing"
  | "creating"
  | "choosing"
  | "adding"
  | "opening"
  | "proving"
  | "claiming"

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
  /** The sign-up's passkey, while the app offers a second key beside it. */
  passkey?: SignUpPasskey
  /** At `choosing`, the page offers a phone key: the phone can make one and holds none that signs. */
  phoneKey?: true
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

/** The app's answer at `choosing`: a phone key, a backup passkey where the person picked, or none. */
export type SecondKeyChoice =
  | { action: "phoneKey" }
  | { action: "backupPasskey"; where: BackupPlace }
  | { action: "skip" }

/**
 * The second keys the app can add at sign-up: a phone key when the phone can make one, and a backup
 * passkey when it can create one.
 */
export interface SecondKeyOffer {
  phoneKey?: true
  backupPasskey?: true
}

export interface SignUpRequests {
  /**
   * Creates an account: draws its @tag, has the app create a passkey named for it, opens the
   * account and claims the tag. With `secondKey`, it waits at `choosing` once the passkey is made,
   * while it can offer one of those keys, and the account opens with the key `signUpAction` adds
   * beside it. A sign-up that failed goes on from its last step, with the same tag, passkey and
   * second key. Refused once an account has signed in.
   *
   * `link` is the shown paylink's id while its `signUp` offers `ticket`, `paid` or `none`. A link
   * that pays for the @tag, its ticket or the tag's own price, is bound to the account, and the
   * account's claim of the link pays the registration. With `none` the sign-up is as without a
   * link, and the link is claimed after. `tag` is the @tag the person picked over the drawn one. It
   * counts until the passkey is made for a tag. A `ticket` link needs one, since no ticket pays for
   * a drawn tag.
   */
  signUp: {
    params: { secondKey?: SecondKeyOffer; link?: string; tag?: string } | null
    result: EnteredAccount
  }
  /**
   * Answers a sign-up at `choosing`. `phoneKey` has the app make a phone key, and `backupPasskey`
   * has it create a passkey where the person picked, under the web's backup rules. The page seals
   * the account's key to it, then the sign-up goes on, and a backup passkey answers how Account
   * protection rates it. It fails with `aborted` when the person closed the prompt, or with the
   * web's refusal of a backup, and the sign-up waits at `choosing` again. `skip` goes on with the
   * passkey alone.
   */
  signUpAction: { params: SecondKeyChoice; result: SignUpPasskey | null }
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
