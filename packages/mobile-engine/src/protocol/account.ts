/** The wallet and the account it opens: sign-in, sign-out and the balance. */

/**
 * A passkey's answer to a sign-in, as iOS returns it. Bytes are hex, and the credential id is
 * base64url. The app picks its challenge and PRF salts, never the page.
 */
export interface PasskeyAssertion {
  credentialId: string
  /** The name the passkey was created with, as the authenticator stored it. */
  userHandle?: string
  authenticatorData: string
  clientDataJSON: string
  /** ASN.1 DER. */
  signature: string
  prfFirst?: string
  prfSecond?: string
  attachment?: "platform" | "cross-platform"
}

export interface EngineBalance {
  /** Whole base units as decimal text: the amount can exceed what a JSON number holds. */
  atomic: string
  decimals: number
  symbol: string
  /** False while a deposit the chain holds is not in this PXE yet: the figure can still climb. */
  complete: boolean
}

/**
 * Where a sign-in the page has taken stands: `waiting` for the wallet to boot, `finding` the
 * account on L1, `needsTag` while the person types the account's @tag, which the passkey does not
 * carry, `clearing` another account's data from the PXE, then `opening` the account in it.
 */
export type SignInStep = "waiting" | "finding" | "needsTag" | "clearing" | "opening"

/** The sign-in the page runs, from the passkey's answer until the account opens or it fails. */
export interface EngineSignIn {
  step: SignInStep
  /** When the step began, in ms since the epoch, by the phone's clock. */
  since: number
  /** At `needsTag`, the last tag typed, which is not the account's. */
  wrongTag?: string
}

/** The account a sign-in opened. */
export interface SignedInAccount {
  address: string
  /** Its name: the one the passkey carries, else the one the person typed at `needsTag`. */
  tag?: string
}

export interface AccountRequests {
  /** The newest block the node reports. */
  blockNumber: { params: null; result: number }
  /** Finds the account the passkey opens and registers it in the PXE. It sends nothing. */
  signIn: { params: PasskeyAssertion; result: SignedInAccount }
  /** Deletes the PXE's data and reloads the page. A failed delete still reloads it. */
  signOut: { params: null; result: null }
  /**
   * Answers a sign-in at `needsTag`. `confirmTag` opens the account when `tag` is its own, and
   * sets `wrongTag` when it is not. `cancel` ends the sign-in with `aborted`.
   */
  signInAction: {
    params: { action: "confirmTag"; tag: string } | { action: "cancel" }
    result: null
  }
}
