/** Creating an account: the page draws its @tag, has the app create its passkey, opens it and claims the tag. */
import type { SignedInAccount } from "./account"
import type { BackupPlace } from "./passkeyCreation"

/**
 * Where a sign-up stands: `waiting` for the wallet to boot, `drawing` the account's @tag,
 * `creating` while the app's passkey sheet is up, `choosing` while the app offers a second key,
 * `adding` while the phone makes its phone key or a backup passkey is created, and the page seals
 * the account's key to it,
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
   */
  signUp: { params: { secondKey: SecondKeyOffer } | null; result: SignedInAccount }
  /**
   * Answers a sign-up at `choosing`. `phoneKey` has the app make a phone key, and `backupPasskey`
   * has it create a passkey where the person picked, under the web's backup rules. The page seals
   * the account's key to it, then the sign-up goes on, and a backup passkey answers how Account
   * protection rates it. It fails with `aborted` when the person closed the prompt, or with the
   * web's refusal of a backup, and the sign-up waits at `choosing` again. `skip` goes on with the
   * passkey alone.
   */
  signUpAction: { params: SecondKeyChoice; result: SignUpPasskey | null }
  /**
   * The app offered a sign-up, as its sheet opened. The page reports the start of the web's sign-up
   * funnel, once per page.
   */
  signUpOffered: { params: null; result: null }
}
