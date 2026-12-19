import type { RememberedAccount, UnlockMethod } from "../engineClient/engineClient.ts"
import { accountPasskeys } from "../signIn/signIn.ts"

/** One passkey Log in offers for a remembered account, each asked for alone. */
export interface PasskeyChoice {
  credentialId: string
  /**
   * What the account's keys on Ethereum make it: the passkey the account signed up with, or a
   * backup. `unknown` for the last used when the page named the others without it.
   */
  role: "signUp" | "backup" | "unknown"
  /** A backup's number among several, from 1, in the order Ethereum lists them. */
  number?: number
  /** The passkey manager it is saved in, such as 1Password, where the page named one. */
  manager?: string
  /** The passkey that last logged in to the account on this phone. */
  lastUsed?: true
  /** It lives on a security key, as the account's record says or the phone saw. */
  securityKey?: true
}

/**
 * The account's phone key on this phone, which Log in offers beside its passkeys. Its log-in asks
 * Face ID, Touch ID or a fingerprint (`phoneKey`) for the key of the remembered account whose last
 * used passkey is `credentialId`.
 */
export interface PhoneKeyChoice {
  credentialId: string
  phoneKey: UnlockMethod["kind"]
}

/** One key Log in offers for a remembered account: one of its passkeys, or its phone key. */
export type LogInChoice = PasskeyChoice | PhoneKeyChoice

/** Log in's open list of keys, for the account `tag` names. */
export interface Choosing {
  tag: string
  choices: readonly LogInChoice[]
}

/** The keys `choosing` lists for `tag`'s Log in, none while it lists another account's. */
export const choicesFor = (choosing: Choosing | undefined, tag: string | undefined) =>
  choosing && choosing.tag === tag ? choosing.choices : undefined

/**
 * The keys Log in offers for `account`: its passkeys, the last used first, then its phone key when
 * the phone checks its owner by `phoneKey`. None for an account with one passkey and no phone key,
 * which Log in asks for at once. `onSecurityKey` names the passkeys the phone has seen on a key,
 * beside those the account's record marks.
 */
export function passkeyChoices(
  account: Pick<RememberedAccount, "credentialId" | "passkeys">,
  onSecurityKey: readonly string[],
): PasskeyChoice[] | undefined
export function passkeyChoices(
  account: Pick<RememberedAccount, "credentialId" | "passkeys">,
  onSecurityKey: readonly string[],
  phoneKey: UnlockMethod["kind"] | undefined,
): LogInChoice[] | undefined
export function passkeyChoices(
  account: Pick<RememberedAccount, "credentialId" | "passkeys">,
  onSecurityKey: readonly string[],
  phoneKey?: UnlockMethod["kind"],
): LogInChoice[] | undefined {
  const offered = accountPasskeys(account)
  if (offered.length < 2 && !phoneKey) return undefined
  const listed = account.passkeys ?? []
  const backups = listed.filter((one) => one.backup)
  const passkeys = offered.map(({ credentialId }): PasskeyChoice => {
    const known = listed.find((one) => one.credentialId === credentialId)
    const number = backups.findIndex((one) => one.credentialId === credentialId) + 1
    return {
      credentialId,
      role: !known ? "unknown" : known.backup ? "backup" : "signUp",
      ...(backups.length > 1 && number > 0 && { number }),
      ...(known?.manager && { manager: known.manager }),
      // With one passkey, beside the phone key, there is no other passkey to tell it from.
      ...(offered.length > 1 &&
        credentialId === account.credentialId && { lastUsed: true as const }),
      ...((known?.securityKey || onSecurityKey.includes(credentialId)) && {
        securityKey: true as const,
      }),
    }
  })
  return phoneKey ? [...passkeys, { credentialId: account.credentialId, phoneKey }] : passkeys
}

/** Whether `choice` is the account's phone key rather than one of its passkeys. */
export const isPhoneKey = (choice: LogInChoice): choice is PhoneKeyChoice => "phoneKey" in choice

/** Log in's lead for `choices`: either of two passkeys, either key beside a phone key, or any of more. */
export const leadOf = (choices: readonly LogInChoice[]): "two" | "twoKeys" | "more" =>
  choices.length > 2 ? "more" : choices.some(isPhoneKey) ? "twoKeys" : "two"
