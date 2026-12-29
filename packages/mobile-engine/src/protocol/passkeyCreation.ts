/** Creating a passkey for a sign-up: the app has iOS create it, and the page holds its key material. */
import type { PasskeyAssertion } from "./account"

/**
 * A new passkey's answer, as iOS returns it. Bytes are hex, and the credential id is base64url.
 * The app picks the challenge and the PRF salts, never the page.
 */
export interface PasskeyRegistration {
  credentialId: string
  /** CBOR, as the authenticator wrote it: the new key, its flags and its provider's id. */
  attestationObject: string
  clientDataJSON: string
  /** Absent when the provider did not evaluate the salts at creation, so the page reads them. */
  prfFirst?: string
  prfSecond?: string
  attachment?: "platform" | "cross-platform"
  /**
   * How the authenticator connects, such as `usb` or `nfc`. The app sends them for a passkey on a
   * security key alone, which passkey-web tells by them.
   */
  transports?: string[]
}

/**
 * The app's answer in place of a passkey's. `noScreenLock`: it opened no passkey sheet, as the phone
 * has no screen lock, which iOS and Android need to create or use a passkey. `unverified`: it
 * opened no passkey sheet, as iOS has not verified that the passkey domain names the app, after the
 * app asked twice. `excluded`: the manager the person picked holds the passkey a backup's creation
 * excluded.
 */
export interface PasskeyRefused {
  refused: "noScreenLock" | "unverified" | "excluded"
}

/** Where a backup passkey goes: a security key, or a password manager. */
export type BackupPlace = "securityKey" | "manager"

/**
 * What a backup passkey's creation adds to a passkey's: the sign-up passkey's credential id,
 * base64url, which the manager that holds it refuses, and where the person picked.
 */
export interface PasskeyBackup {
  exclude: string
  where: BackupPlace
}

/** A creation recorded for a build that cannot ask iOS, as `createPasskey` would receive it. */
export interface RecordedCreation {
  /** The handle the passkey was created with, in hex. It carries the passkey's name. */
  userHandle: string
  created: PasskeyRegistration
  /** The read of its PRF, when the creation gave none. */
  read?: PasskeyAssertion
}

/** The name a new passkey carries: the account's tag, without the @. */
export interface PasskeyName {
  name: string
}

export interface PasskeyCreationRequests {
  /**
   * Has the app create a passkey for the name under the web wallet's rules, and holds its key
   * material in the page for the account that follows. It registers nothing, and it is refused
   * once an account has signed in.
   */
  createPasskey: { params: PasskeyName; result: null }
  /** `createPasskey` over a recorded creation, for a build that cannot ask iOS. */
  createPasskeyFromRecord: { params: RecordedCreation; result: null }
}
