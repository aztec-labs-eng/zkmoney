import type { EngineProtection, ProtectionKey } from "@obsidion/mobile-engine/protocol"
import type {
  protectionLevel,
  ProtectionLevel,
} from "@obsidion/wallet-features/identity/protectionLevel"
import type { protectionSentence } from "@obsidion/wallet-features/identity/protectionSentence"
import type { RememberedAccount } from "../engineClient/engineClient.ts"
import { readySentence, type ReadyCopy } from "../secondKey/secondKey.ts"

/** The web's rating of an account's keys: its level, and the sentence for that level. */
export interface Rating {
  level: typeof protectionLevel
  sentence: typeof protectionSentence
}

/** The app's own sentences for the protection card, where the web's don't fit a phone. */
export interface ProtectionCopy {
  /** Poor, for a passkey on this phone alone: the web's says computer. */
  poorPhone: string
  /** Excellent with this phone's phone key, by where the passkey lives. */
  ready: ReadyCopy
  /** Excellent while only the passkey works here: the phone key is another phone's. */
  passkeyOnly: string
}

/** The protection card: its level, and one sentence on what the level means for this account. */
export interface ProtectionView {
  level: ProtectionLevel
  sentence: string
}

/**
 * How many of the account's keys still sign. A phone key that stopped never signs again: a change to
 * Face ID or the fingerprints ends it for good.
 */
const signing = (second: EngineProtection["second"]) => (second && second !== "stopped" ? 2 : 1)

/** The account's level, as the web rates the keys that still sign. */
export const levelOf = ({ passkey, second }: EngineProtection, rating: Pick<Rating, "level">) =>
  rating.level({ passkeys: signing(second), deviceBound: passkey?.deviceBound })

/**
 * `protection` with what the phone remembers of where the account's passkey lives, as Log in's list
 * shows it: a log-in's answer names no manager, and a phone key's log-in rates no passkey at all.
 * `onSecurityKey` names the passkeys the phone has seen on a key.
 */
export function withRemembered(
  protection: EngineProtection,
  account: Pick<RememberedAccount, "credentialId" | "passkeys"> | undefined,
  onSecurityKey: readonly string[],
): EngineProtection {
  if (!account) return protection
  const { credentialId, passkeys } = account
  const known = passkeys?.find((one) => one.credentialId === credentialId)
  const securityKey = !!known?.securityKey || onSecurityKey.includes(credentialId)
  const passkey = protection.passkey ?? { securityKey, deviceBound: securityKey }
  return {
    ...protection,
    passkey: { ...(known?.manager && { manager: known.manager }), ...passkey },
  }
}

/**
 * Which of the account's two passkeys logged in on this phone: its first, made at sign-up, or a
 * backup it added. None while the account has one passkey, beside a phone key or alone, since
 * there is nothing to tell apart, and none when the phone key logged in.
 */
export const loggedInWith = ({ backup, second, byPhoneKey }: EngineProtection) =>
  second === "passkey" && !byPhoneKey ? (backup ? "backup" : "signUp") : undefined

/** One of the keys Account protection lists: the passkey this phone signs in with, or the other. */
export interface ListedKey {
  key: "signedIn" | ProtectionKey
  badges?: readonly ("loggedIn" | "approvesPayments")[]
}

/**
 * The account's keys in one order, whichever logged in: the first passkey, the backup, then the
 * phone key. With two keys, a badge marks the one that logged in on this phone, and another marks
 * this phone's phone key, which approves payments here.
 */
export function listedKeys({ backup, second, byPhoneKey }: EngineProtection): ListedKey[] {
  if (!second) return [{ key: "signedIn" }]
  const signedIn: ListedKey = { key: "signedIn", ...(!byPhoneKey && { badges: ["loggedIn"] }) }
  if (second === "passkey") {
    const other: ListedKey = { key: second }
    return backup ? [other, signedIn] : [signedIn, other]
  }
  const badges: ListedKey["badges"] = [
    ...(byPhoneKey ? (["loggedIn"] as const) : []),
    ...(second === "phoneKey" ? (["approvesPayments"] as const) : []),
  ]
  return [signedIn, { key: second, ...(badges.length > 0 && { badges }) }]
}

/**
 * The account's protection card, rated as the web rates it. The sentence is the web's, except
 * where the phone key decides it, and for a passkey on this phone alone. A phone key that stopped
 * rates as the passkey alone.
 */
export function protectionView(
  { passkey, second }: EngineProtection,
  rating: Rating,
  copy: ProtectionCopy,
): ProtectionView {
  const passkeys = signing(second)
  const level = levelOf({ passkey, second }, rating)
  const securityKey = passkey?.securityKey ?? false
  const web = () => rating.sentence({ level, passkeys, securityKey, manager: passkey?.manager })
  switch (second) {
    case "phoneKey":
      return { level, sentence: readySentence(passkey, copy.ready) }
    case "otherPhone":
      return { level, sentence: copy.passkeyOnly }
    case undefined:
    case "stopped":
      return { level, sentence: level === "poor" && !securityKey ? copy.poorPhone : web() }
    default:
      return { level, sentence: web() }
  }
}
