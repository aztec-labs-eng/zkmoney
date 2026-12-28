/** Account protection: the account's keys, as Settings shows them. */
import type { SignUpPasskey } from "./signUp"

/**
 * The account's key beside the passkey that signed in on this phone. `phoneKey` is this phone's,
 * which signs payments here, and `stopped` is this phone's once Face ID or the fingerprints changed
 * since it was made. `otherPhone` is another phone's phone key, which works only on that phone.
 * `passkey` is a passkey: the backup beside the account's first, or the first beside a backup.
 * `unread` when the chain didn't say which.
 */
export type ProtectionKey = "phoneKey" | "stopped" | "otherPhone" | "passkey" | "unread"

/** The account's keys, read when Settings asks. */
export interface EngineProtection {
  /**
   * The passkey that signed in on this phone, as its creation or its sign-in answer rated it.
   * Absent after a phone key's log-in, where no passkey answers, and for an account a page kept
   * before it rated passkeys.
   */
  passkey?: SignUpPasskey
  /** That passkey is a backup the account added, not its first. */
  backup?: true
  /** The account's phone key logged in on this phone, in place of the passkey. */
  byPhoneKey?: true
  /** The account's second key. Absent while it has one key. */
  second?: ProtectionKey
}

export interface ProtectionRequests {
  /** The open account's keys. Refused with no account open. */
  accountProtection: { params: null; result: EngineProtection }
}
