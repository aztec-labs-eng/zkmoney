/** The wallet and the account it opens: sign-in, sign-out and the balance. */
import type { MadePhoneKey } from "./phoneKey"
import type { SignUpPasskey } from "./signUp"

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
  /**
   * The balance reads $0, and this session has not read back the account's past deposits and its
   * moves from Savings yet, or one that came back is still landing. Its money may be in one, so the
   * $0 is not known. Never for an account the sign-up on this page made.
   */
  rebuilding?: true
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
  /** The key the app kept opens the account: no passkey answered. */
  kept?: true
}

/**
 * What opens the account a passkey signed in without the passkey, its master key among it. The
 * page hands it to the app, which keeps it on the phone while the phone has a screen lock, and the
 * app hands it back on a later launch (internal-docs/mobile/README.md, "Where keys rest"). It never reaches
 * the app's JavaScript.
 */
export interface KeptAccount {
  version: 1
  /** The account's master key, 0x-prefixed hex. */
  msk: string
  address: string
  /** The key of the passkey that signed in, 64 bytes x‖y hex. */
  pubkeyHex: string
  /** Every key the account lists. */
  passkeys: readonly string[]
  tag: string
  /** The passkey that signed in, base64url: it signs the account's payments. */
  credentialId: string
  /** The passkey that signed in is a backup the web wallet added. A record without it is the root's. */
  backup?: true
  /**
   * What Account protection rates the passkey that signed in on. Absent after a phone key's log-in
   * and from an older page's record.
   */
  passkey?: SignUpPasskey
  /** The account's phone key logged in, and the passkey is the one the phone remembers it by. */
  byPhoneKey?: true
}

/** The account a sign-in opened. */
export interface SignedInAccount {
  address: string
  /** Its name: the one the passkey carries, else the one the person typed at `needsTag`. */
  tag?: string
  /**
   * The slot of the phone key the account lists on this phone, which the app remembers with the
   * account so a later log-in can offer the phone key. Absent when the account lists none here.
   */
  phoneKeySlot?: string
}

/**
 * A log-in with the phone key of an account the phone remembers. The app reads the key's secret
 * behind Face ID or a fingerprint and hands it to the page itself, so its JavaScript never sends
 * this.
 */
export interface PhoneKeySignIn {
  /** The remembered account's @tag, whose keys on Ethereum list the phone key. */
  tag: string
  /** The passkey the phone remembers the account by, base64url: it signs the account's payments. */
  credentialId: string
  /** The phone key, with the secret its envelope opens with. */
  phoneKey: MadePhoneKey
}

/** A passkey an account lists on Ethereum, by the id a sign-in asks the phone for it with. */
export interface AccountPasskey {
  /** base64url. */
  credentialId: string
  /** A backup passkey the web wallet added. Absent for the passkey the account signed up with. */
  backup?: true
  /**
   * The manager the passkey is saved in, by the name it goes by, such as 1Password or a YubiKey
   * model. Absent where no record of the passkey's creation names one.
   */
  manager?: string
  /** The account's record says the passkey was made on a security key. */
  securityKey?: true
}

/** The account a sign-in opened, and its passkeys, so the phone can offer each at the next log-in. */
export interface EnteredAccount extends SignedInAccount {
  /**
   * Every passkey the account lists on Ethereum, by id, without a phone key, which never logs in.
   * A sign-up's names the one passkey it made. Absent when the page couldn't read them in time or
   * found none, and then the phone keeps the ones it knew.
   */
  passkeys?: readonly AccountPasskey[]
}

export interface AccountRequests {
  /** The newest block the node reports. */
  blockNumber: { params: null; result: number }
  /**
   * Boots the wallet again now, ahead of the backoff, after a boot that failed. Does nothing while
   * a boot runs or once the wallet is ready.
   */
  retryBoot: { params: null; result: null }
  /** Finds the account the passkey opens and registers it in the PXE. It sends nothing. */
  signIn: { params: PasskeyAssertion; result: EnteredAccount }
  /**
   * Opens the account the app kept, without its passkey. The app hands the key to the page itself,
   * so its JavaScript never sends this. A key that opens no account here is deleted.
   */
  reopen: { params: KeptAccount; result: EnteredAccount }
  /**
   * Opens a remembered account with its phone key, which opens the master key's envelope as a
   * backup passkey's PRF does. The account then signs with its passkey, as after a sign-in with it.
   */
  phoneKeySignIn: { params: PhoneKeySignIn; result: EnteredAccount }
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
