import { WalletError, type PasskeyRefusalCode } from "@obsidion/core/errors"
import type { LocalManager } from "../rules/laptopCreation.js"
import { PROTON_PASS, WINDOWS_HELLO } from "../rules/passkeyProviders.js"
import { MAC_FIREFOX_FLOOR, MAC_SAFARI_FLOOR } from "../browser/passkeyCapabilities.js"
import {
  IOS_PASSKEY_FLOOR,
  MACOS_APPLE_PRF_FLOOR,
  type UserAgentInfo,
  windowsReleaseFromHints,
} from "../browser/userAgentInfo.js"

/**
 * The passkey policy's refusals, as `WalletError` codes. Each carries in `data` the facts other
 * code branches on and the keys and names its words pick; wallet-features' catalog words each code.
 */

type Data = Readonly<Record<string, string | undefined>>

/** A passkey refusal: its code, and the data its words and its readers pick from. */
function refusal(code: PasskeyRefusalCode, data: Data = {}, cause?: unknown): WalletError {
  const set: Record<string, string> = {}
  for (const [key, value] of Object.entries(data)) if (value !== undefined) set[key] = value
  return new WalletError(code, undefined, { data: set, ...(cause !== undefined && { cause }) })
}

/**
 * The managers the laptop's own route admits, carried by a refusal raised on that route so its
 * words name those and the phone instead of the phone-route list.
 */
export type LocalRouteOptions = { localManagers?: readonly LocalManager[] }

/** A line after a refusal, saying how to keep what answered out of the next attempt; Bitwarden's names the page's host. */
export type Advice = { advice: "bitwarden"; host: string } | { advice: "samsungPass" }

/** The laptop's own route ends on the managers its retry names, or the phone when none is left. */
const localTail = (managers: readonly LocalManager[]): Data =>
  managers.length ? { tail: "local", managers: managers.join(",") } : { tail: "phone" }

/**
 * A laptop ceremony answered from the laptop's own passkey instead of another device. A sign-up
 * whose answering provider is known names it, so the retry can get past that provider's offer; an
 * unnamed sign-up is told where to create the passkey, since it has none yet. A sign-in carries no
 * data.
 */
export const phoneRequired = (
  options: {
    providerName?: string
    ceremony?: "create" | "sign-in"
    advice?: Advice
  } & LocalRouteOptions = {},
): WalletError =>
  refusal("passkey.phoneRequired", {
    ...(options.localManagers
      ? { variant: "local", ...localTail(options.localManagers) }
      : {
          variant:
            options.providerName === WINDOWS_HELLO
              ? "windowsHello"
              : options.providerName
              ? "named"
              : options.ceremony === "create"
              ? "create"
              : undefined,
        }),
    provider: options.providerName,
    ...options.advice,
  })

/** The passkey is device-bound (or its backup flag could not be read), so no other device could ever open the wallet. */
export const deviceBound = (options: LocalRouteOptions = {}): WalletError =>
  refusal("passkey.deviceBound", options.localManagers ? localTail(options.localManagers) : {})

/**
 * A laptop's own passkey the local route cannot keep: saved in Apple Passwords where it gives no
 * key (`apple`) or where the row withdrew it (`apple-withdrawn`), by a manager that withheld its id
 * (`unnamed`), by one that withheld it on a row admitting Windows Hello, the only admitted manager
 * measured to do so (`windows-hello`), or not by a manager on this computer at all (`not-local`, an
 * extension relabelling its in-page answer). Each names the managers the row admits and the phone.
 */
export type LaptopRefusalKind =
  | "apple"
  | "apple-withdrawn"
  | "unnamed"
  | "windows-hello"
  | "not-local"

export const laptopRefused = (
  kind: LaptopRefusalKind,
  managers: readonly LocalManager[] = [],
): WalletError =>
  refusal("passkey.laptopRefused", {
    kind,
    ...localTail(managers),
    macosFloor: kind === "apple" ? MACOS_APPLE_PRF_FLOOR : undefined,
  })

/**
 * Apple Passwords refused on this computer, rather than withdrawn from the row: the card leads with
 * the phone and links the docs entry that explains it.
 */
export const appleRefusedHere = (e: {
  code?: string
  data?: Readonly<Record<string, string>>
}): boolean => e.code === "passkey.laptopRefused" && e.data?.kind === "apple"

/**
 * A creation that could not be finished from what came back: a laptop creation the browser
 * mislabelled, without key material or a backup flag, that is not followed up (`mislabelled`),
 * a follow-up answered by a different passkey than the one just made (`other-credential`), or
 * one on this computer's route, without key material, in a browser whose label for where the
 * answer came from can't be trusted (`unverified`); see the creation driver. Its own refusal: the
 * provider is fine, so neither `passkey.noPrf` nor `passkey.phoneUnreachable` tells the truth.
 */
export const creationIncomplete = (
  kind: "mislabelled" | "other-credential" | "unverified",
): WalletError => refusal("passkey.creationIncomplete", { kind })

/**
 * The provider returned no PRF output at creation nor on the follow-up assertion. `manager` is the
 * laptop manager a creation's answer named; a sign-in names none, and an iPhone's is told a Proton
 * Pass passkey cannot open the wallet there.
 */
export const noPrf = (
  options: { manager?: LocalManager; signInOnIos?: true } & LocalRouteOptions = {},
): WalletError =>
  refusal("passkey.noPrf", {
    manager: options.manager,
    ...(options.localManagers && localTail(options.localManagers)),
    advice: options.signInOnIos ? "signInOnIos" : undefined,
  })

/**
 * The creation response reported a provider outside the measured set, or Proton Pass where its rule
 * does not admit it. Off the laptop's own route the retry names a security key too: every sheet the
 * wallet opens can offer one.
 */
export const providerUnsupported = (
  kind: "manager" | "security-key",
  options: {
    providerName?: string
    /** The browser's claims; an iPhone's Proton Pass answer gets words about its app. */
    userAgent?: UserAgentInfo
    advice?: Advice
  } & LocalRouteOptions = {},
): WalletError => {
  const { providerName, localManagers } = options
  const local = localManagers && localTail(localManagers)
  const words: Data =
    kind === "security-key"
      ? { variant: "securityKey", ...local }
      : providerName === PROTON_PASS && options.userAgent?.osFamily === "ios"
      ? { variant: "protonIos", tail: "protonIos" }
      : providerName === PROTON_PASS && localManagers?.includes("proton")
      ? { variant: "protonSheet", ...local }
      : { ...(local ?? { tail: "managersOrKey" }) }
  return refusal("passkey.providerUnsupported", {
    kind,
    provider: providerName,
    ...words,
    ...options.advice,
  })
}

/** The provider evaluated only one of the two salts, and not the one this route binds to. */
export const singleSalt = (options: LocalRouteOptions = {}): WalletError =>
  refusal("passkey.singleSalt", options.localManagers ? localTail(options.localManagers) : {})

/** Why a passkey could not become a backup passkey. */
export const BACKUP_REFUSAL_KINDS = [
  "provider",
  "no-prf",
  "key-no-prf",
  "unverified",
  "other-credential",
  "same-manager",
] as const
export type BackupRefusalKind = (typeof BACKUP_REFUSAL_KINDS)[number]

/** A passkey that cannot be a backup passkey; `variant` picks its sheet's words. */
export function backupRefused(
  kind: BackupRefusalKind,
  options: {
    providerName?: string
    userAgent?: UserAgentInfo
    /** A manager this device admits answered from another one; it is told the route, not that it never can. */
    overQr?: boolean
  } = {},
): WalletError {
  return refusal("passkey.backupRefused", {
    kind,
    variant: backupVariant(kind, options),
    provider: options.providerName,
  })
}

/** Windows Hello returns key material only on Windows 11 with the February 2026 update or later. */
function backupVariant(
  kind: BackupRefusalKind,
  {
    providerName,
    userAgent,
    overQr,
  }: { providerName?: string; userAgent?: UserAgentInfo; overQr?: boolean },
): string {
  switch (kind) {
    case "provider":
      if (providerName === PROTON_PASS && userAgent?.osFamily === "ios") return "providerProtonIos"
      return overQr ? "providerOverQr" : "provider"
    case "no-prf":
      if (providerName !== WINDOWS_HELLO) return "noPrf"
      return userAgent && windowsReleaseFromHints(userAgent) === "10"
        ? "noPrfWindows10"
        : "noPrfWindowsHello"
    case "key-no-prf":
      return "keyNoPrf"
    case "unverified":
      return "unverified"
    case "other-credential":
      return "otherCredential"
    case "same-manager":
      return "sameManager"
  }
}

/**
 * Why a backup passkey the account already has was refused: the sign-up passkey itself, a passkey
 * made for another account, or one without the key material or the user check a backup needs.
 */
export const EXISTING_BACKUP_REFUSAL_KINDS = [
  "sign-up",
  "other-account",
  "no-prf",
  "unverified",
] as const
export type ExistingBackupRefusalKind = (typeof EXISTING_BACKUP_REFUSAL_KINDS)[number]

/** A backup passkey the account already has, picked to bring back, that can't be its backup. */
export const existingBackupRefused = (kind: ExistingBackupRefusalKind): WalletError =>
  refusal("passkey.existingBackupRefused", { kind })

/** This browser is below the floor for creating a wallet passkey on a phone. */
export const phoneUnreachable = (): WalletError =>
  refusal("passkey.phoneUnreachable", {
    variant: "floors",
    safariFloor: MAC_SAFARI_FLOOR,
    firefoxFloor: MAC_FIREFOX_FLOOR,
  })

/**
 * The browser refused a request for a passkey that belongs to another zk.money site. `bitwarden`:
 * Bitwarden's extension sent the refusal.
 */
export const relatedOrigin = (
  cause: unknown,
  options: { iosBelowFloor?: boolean; bitwarden?: boolean; advice?: Advice } = {},
): WalletError =>
  refusal(
    "passkey.relatedOrigin",
    {
      ...(options.iosBelowFloor && { variant: "iosBelowFloor", iosFloor: IOS_PASSKEY_FLOOR }),
      bitwarden: options.bitwarden ? "true" : undefined,
      ...options.advice,
    },
    cause,
  )

const EXTENSION_SCRIPT_RE = /(?:chrome|moz|safari-web)-extension:\/\//

/** A password manager's extension answered the request and failed with a plain `Error` of its own. */
export function isExtensionPasskeyError(err: unknown): boolean {
  try {
    const { name, message, stack } = err as { name?: unknown; message?: unknown; stack?: unknown }
    if (name !== "Error" || typeof stack !== "string") return false
    return EXTENSION_SCRIPT_RE.test(
      typeof message === "string" ? stack.replace(message, "") : stack,
    )
  } catch {
    return false
  }
}

/** The browser's passkey prompt was closed, or timed out, before it answered. Nothing was signed. */
export function isPasskeyCancelled(err: unknown): boolean {
  const name = (err as { name?: unknown } | null)?.name
  return name === "NotAllowedError" || name === "AbortError"
}

/**
 * Marks an error thrown after the browser returned a credential: whatever the prompt saved is still
 * there. A non-enumerable symbol property, since the browser's and an extension's errors are not
 * ours.
 */
const WRITTEN = Symbol("passkeyWritten")

export function markPasskeyWritten<T>(err: T): T {
  if (typeof err === "object" && err !== null)
    Reflect.defineProperty(err, WRITTEN, { value: true, configurable: true })
  return err
}

/** Whether a passkey was written before this error, or before the error it carries as `cause`. */
export function passkeyWritten(err: unknown): boolean {
  if (typeof err !== "object" || err === null) return false
  if (Object.hasOwn(err, WRITTEN)) return true
  const cause = (err as { cause?: unknown }).cause
  return typeof cause === "object" && cause !== null && Object.hasOwn(cause, WRITTEN)
}
