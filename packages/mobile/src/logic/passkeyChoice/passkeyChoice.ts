import type { RememberedAccount } from "../engineClient/engineClient.ts"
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

/** Log in's open list of passkeys, for the account `tag` names. */
export interface Choosing {
  tag: string
  choices: readonly PasskeyChoice[]
}

/** The passkeys `choosing` lists for `tag`'s Log in, none while it lists another account's. */
export const choicesFor = (choosing: Choosing | undefined, tag: string | undefined) =>
  choosing && choosing.tag === tag ? choosing.choices : undefined

/**
 * The passkeys Log in offers for `account`, the last used first, or none for an account with one
 * passkey, which Log in asks for at once. `onSecurityKey` names the passkeys the phone has seen
 * on a key, beside those the account's record marks.
 */
export function passkeyChoices(
  account: Pick<RememberedAccount, "credentialId" | "passkeys">,
  onSecurityKey: readonly string[],
): PasskeyChoice[] | undefined {
  const offered = accountPasskeys(account)
  if (offered.length < 2) return undefined
  const listed = account.passkeys ?? []
  const backups = listed.filter((one) => one.backup)
  return offered.map(({ credentialId }) => {
    const known = listed.find((one) => one.credentialId === credentialId)
    const number = backups.findIndex((one) => one.credentialId === credentialId) + 1
    return {
      credentialId,
      role: !known ? "unknown" : known.backup ? "backup" : "signUp",
      ...(backups.length > 1 && number > 0 && { number }),
      ...(known?.manager && { manager: known.manager }),
      ...(credentialId === account.credentialId && { lastUsed: true as const }),
      ...((known?.securityKey || onSecurityKey.includes(credentialId)) && {
        securityKey: true as const,
      }),
    }
  })
}
