/**
 * The sign-in, once a passkey's answer found its account: the tag the person types when the passkey
 * carries none of the account's.
 */

import type { EngineFailure } from "../protocol"

/**
 * The account a passkey's answer found, waiting for its tag. The passkey carries no tag that hashes
 * to the one the account registered or reserved, and only that hash is on chain and in the claim
 * ledger. The page keeps the account, so the typed tag opens it with no second passkey prompt.
 */
export interface EngineSignIn {
  step: "needsTag"
  /** The page opens the account under the typed tag. */
  confirming: boolean
  /** "tagMismatch": the typed tag isn't the account's. The next action clears it. */
  refusal?: "tagMismatch"
  /** Why the account didn't open under a tag that matched. The next action clears it. */
  failure?: EngineFailure
}

/** One step of the sign-in, while `EngineState.signIn` is set. */
export type SignInAction =
  /** Opens the account under the typed tag, once it hashes to the account's. */
  | { action: "confirmTag"; tag: string }
  /** Drops the account, for another sign-in or a sign-up. Refused while a tag opens it. */
  | { action: "cancel" }

export interface SignInRequests {
  /** Its reply is null once the action is done: `EngineState.signIn` and `account` show where it ended. */
  signInAction: { params: SignInAction; result: null }
}
