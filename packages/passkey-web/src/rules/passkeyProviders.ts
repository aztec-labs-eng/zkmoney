import {
  APPLE_ICLOUD_AAGUIDS,
  GPM_AAGUID,
  LEDGER_AAGUIDS,
  LEDGER_FLEX_AAGUID,
  LEDGER_NANO_GEN5_AAGUID,
  LEDGER_NANO_S_AAGUID,
  LEDGER_NANO_S_PLUS_AAGUID,
  LEDGER_NANO_X_AAGUID,
  LEDGER_STAX_AAGUID,
  ONEPASSWORD_AAGUID,
  SECURITY_KEY_AAGUIDS,
  TREZOR_AAGUID,
  YUBIKEY_5_NFC_AAGUID,
  YUBIKEY_5_SERIES_AAGUID,
  YUBIKEY_5_SERIES_NFC_AAGUID,
  YUBIKEY_5_USB_A_AAGUID,
  YUBIKEY_5_USB_C_AAGUID,
  ZERO_AAGUID,
} from "@obsidion/core/constants"
import type { LocalManager } from "./laptopCreation.js"
import type { DevicePosture } from "../browser/devicePosture.js"
import type { OsFamily, UserAgentInfo } from "../browser/userAgentInfo.js"
import type { PasskeyAttachment } from "../ceremony/passkeyCeremony.js"
import type { PasskeyProvider } from "@obsidion/core/passkeyTelemetry"

/**
 * Which passkey providers may create a wallet, and what to call the ones that may not.
 *
 * Only providers measured on the routes the wallet uses are admitted here, and every other reported
 * id is refused at creation even when it returns key material:
 * how an unmeasured provider derives that material is unknown, and a wallet bound to it may be one
 * no other browser can ever reproduce. A security key is checked against the key set and a phone
 * passkey against the managers, so a class and an id that contradict each other are refused too.
 * Windows Hello, Proton Pass and Samsung Pass pass beside this set under rules of their own: the
 * laptop rows, `protonPassAdmitted` and `samsungPassRouteAdmitted`.
 *
 * An absent or all-zero id passes either check. iCloud reports zeros on iOS and Chromium zeros
 * every security key's, so refusing a missing id would refuse two of the providers we support. The
 * id is self-reported under `attestation: "none"` and is steering, never a security control; the
 * backup, PRF and route gates are what actually defend the account.
 *
 * Apple Passwords counts under each of its ids: iOS 27.3 reports a new one for the same store, and
 * older and newer devices must both keep working.
 */
export const PASSKEY_MANAGER_AAGUIDS: ReadonlySet<string> = new Set([
  ...APPLE_ICLOUD_AAGUIDS,
  GPM_AAGUID,
  ONEPASSWORD_AAGUID,
])

/** Works on one route only, so it is not in the set above; see `samsungPassRouteAdmitted`. */
export const SAMSUNG_PASS_AAGUID = "53414d53-554e-4700-0000-000000000000"

/** The id Chromium's virtual authenticators report, which the wallet's browser-test build admits. */
export const CHROMIUM_VIRTUAL_AUTHENTICATOR_AAGUID = "01020304-0506-0708-0102-030405060708"

/** What iCloud Keychain calls itself under each of its ids. */
const APPLE_PASSWORDS = "Apple Passwords"

/** The name a refusal gives Windows' own passkey store; its copy is about Windows' prompt. */
export const WINDOWS_HELLO = "Windows Hello"

/** The ids Windows Hello reports, one per authenticator Windows may run it on. */
const WINDOWS_HELLO_AAGUIDS = [
  "08987058-cadc-4b81-b6e1-30de50dcbe96",
  "9ddd1817-af5a-4672-a2b9-3e3dd95000a9",
  "6028b017-b1d4-4c02-b4b3-afcdafc96bb2",
] as const

/** The name a refusal gives Proton Pass; its iPhone app has copy of its own. */
export const PROTON_PASS = "Proton Pass"

/** The one id Proton Pass reports, from its extension and its apps alike. */
export const PROTON_PASS_AAGUID = "50726f74-6f6e-5061-7373-50726f746f6e"

/**
 * The providers a refusal might have to name, and the slug telemetry counts each under.
 * Best-effort: an id absent here yields generic copy rather than an invented name.
 */
const PROVIDERS: Readonly<Record<string, { name: string; slug: PasskeyProvider }>> = {
  "adce0002-35bc-c60a-648b-0b25f1f05503": { name: "Chrome", slug: "chrome_profile" },
  // Chromium's profile store on any build without Google branding, named for the commonest one.
  "b5397666-4885-aa6b-cebf-e52262a439a2": { name: "Brave", slug: "chromium_profile" },
  ...Object.fromEntries(
    APPLE_ICLOUD_AAGUIDS.map((id) => [
      id,
      { name: APPLE_PASSWORDS, slug: "icloud_keychain" as const },
    ]),
  ),
  "dd4ec289-e01d-41c9-bb89-70fa845d4bf2": {
    name: "Apple Passwords (managed)",
    slug: "icloud_keychain",
  },
  [GPM_AAGUID]: { name: "Google Password Manager", slug: "google_password_manager" },
  ...Object.fromEntries(
    WINDOWS_HELLO_AAGUIDS.map((id) => [
      id,
      { name: WINDOWS_HELLO, slug: "windows_hello" as const },
    ]),
  ),
  [ONEPASSWORD_AAGUID]: { name: "1Password", slug: "1password" },
  "d548826e-79b4-db40-a3d8-11116f7e8349": { name: "Bitwarden", slug: "bitwarden" },
  "b84e4048-15dc-4dd0-8640-f4f60813c8af": { name: "NordPass", slug: "nordpass" },
  [YUBIKEY_5_USB_A_AAGUID]: { name: "YubiKey 5 USB-A", slug: "yubikey" },
  [YUBIKEY_5_USB_C_AAGUID]: { name: "YubiKey 5 USB-C", slug: "yubikey" },
  [YUBIKEY_5_NFC_AAGUID]: { name: "YubiKey 5 NFC", slug: "yubikey" },
  [YUBIKEY_5_SERIES_NFC_AAGUID]: { name: "YubiKey 5 NFC", slug: "yubikey" },
  [YUBIKEY_5_SERIES_AAGUID]: { name: "YubiKey 5 series", slug: "yubikey" },
  "f8a011f3-8c0a-4d15-8006-17111f9edc7d": { name: "Security Key by Yubico", slug: "yubikey" },
  [LEDGER_NANO_X_AAGUID]: { name: "Ledger Nano X", slug: "ledger" },
  [LEDGER_NANO_S_AAGUID]: { name: "Ledger Nano S", slug: "ledger" },
  [LEDGER_NANO_S_PLUS_AAGUID]: { name: "Ledger Nano S Plus", slug: "ledger" },
  [LEDGER_FLEX_AAGUID]: { name: "Ledger Flex", slug: "ledger" },
  [LEDGER_STAX_AAGUID]: { name: "Ledger Stax", slug: "ledger" },
  [LEDGER_NANO_GEN5_AAGUID]: { name: "Ledger Nano Gen5", slug: "ledger" },
  [TREZOR_AAGUID]: { name: "Trezor", slug: "trezor" },
  "531126d6-e717-415c-9320-3d9aa6981239": { name: "Dashlane", slug: "dashlane" },
  [PROTON_PASS_AAGUID]: { name: PROTON_PASS, slug: "proton_pass" },
  [SAMSUNG_PASS_AAGUID]: { name: "Samsung Pass", slug: "samsung_pass" },
  // Windows' synced provider, a plugin beside Windows Hello: named, not admitted.
  "d3452668-01fd-4c12-926c-83a4204853aa": {
    name: "Microsoft Password Manager",
    slug: "microsoft_password_manager",
  },
}

/** What a creation reported beside its provider id, which can tell iCloud Keychain without one. */
export type CreationTrace = {
  /** The id as attested, all zeros included. */
  attestedAaguid?: string
  backupEligible?: boolean
  authenticatorAttachment?: PasskeyAttachment
  osFamily?: OsFamily
  /** The creation was judged a security key. */
  securityKey?: boolean
}

/**
 * iCloud Keychain where it reported no id, as it does to an app on iOS: a backup-eligible platform
 * passkey made on an Apple device, with an id attested as all zeros. A security key has neither the
 * attachment nor the backup flag, and a zero id off Apple's platforms may be any provider. A
 * third-party manager on an Apple device that withholds its id looks the same, and is counted here.
 */
function isAppleZeroId(created: CreationTrace): boolean {
  return (
    created.attestedAaguid?.toLowerCase() === ZERO_AAGUID &&
    created.backupEligible === true &&
    created.authenticatorAttachment === "platform" &&
    (created.osFamily === "ios" || created.osFamily === "macos")
  )
}

/**
 * A provider's name for a refusal message or a passkey's row; undefined where naming one would be
 * a guess. Every Ledger and Trezor id is listed above, and every Yubico id is admitted, so an
 * unlisted one in the key set is still named for what it is. A missing or all-zero id is named only
 * from `created`, the creation that reported it, and only as Apple Passwords.
 */
export function providerNameFor(
  aaguid: string | undefined,
  created?: CreationTrace,
): string | undefined {
  const id = aaguid?.toLowerCase()
  if (!id || id === ZERO_AAGUID)
    return created && !created.securityKey && isAppleZeroId(created) ? APPLE_PASSWORDS : undefined
  if (Object.hasOwn(PROVIDERS, id)) return PROVIDERS[id]!.name
  return SECURITY_KEY_AAGUIDS.has(id) ? "YubiKey" : undefined
}

/**
 * Authenticators known never to store the credential they create: each answers only a request that
 * names the credential id.
 */
export const NEVER_STORES_CREDENTIAL_AAGUIDS: ReadonlySet<string> = new Set(LEDGER_AAGUIDS)

/** The syncing password managers the table above names. */
const SYNCING_MANAGERS: ReadonlySet<PasskeyProvider> = new Set([
  "icloud_keychain",
  "google_password_manager",
  "1password",
  "bitwarden",
  "nordpass",
  "dashlane",
  "proton_pass",
  "samsung_pass",
])

/**
 * Whether a new passkey is non-discoverable: a browser finds it only by its credential id.
 *
 * A passkey a syncing password manager keeps is stored by that manager, so it is discoverable
 * whatever `credProps.rk` says: Safari may report `rk` false, or leave it out, for a passkey iCloud
 * Keychain did store. So a passkey is discoverable when its authenticator reported storing it, or
 * when it is backup-eligible and either a syncing manager above made it or it is a platform passkey
 * on an Apple device with a zero id, which is Apple Passwords on iOS. An authenticator known never
 * to store a credential is non-discoverable whatever it reports, and so is every other passkey: an
 * unknown provider, a zero id off Apple's platforms, or one whose backup flag is missing.
 */
export function isNonDiscoverable(created: {
  discoverable?: boolean
  aaguid?: string
  /** The id as attested, all zeros included. */
  attestedAaguid?: string
  backupEligible?: boolean
  authenticatorAttachment?: PasskeyAttachment
  osFamily?: OsFamily
}): boolean {
  const id = created.aaguid?.toLowerCase()
  if (NEVER_STORES_CREDENTIAL_AAGUIDS.has(id ?? "")) return true
  if (created.discoverable === true) return false
  if (created.backupEligible !== true) return true
  if (
    id !== undefined &&
    Object.hasOwn(PROVIDERS, id) &&
    SYNCING_MANAGERS.has(PROVIDERS[id]!.slug)
  ) {
    return false
  }
  return !isAppleZeroId(created)
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/

/**
 * The telemetry slug for a reported AAGUID. All zeros is a provider that did not report itself;
 * no id, the stored `unknown` sentinel, or anything that is not a UUID says nothing at all.
 */
export function providerSlugFor(aaguid: string | undefined): PasskeyProvider {
  if (typeof aaguid !== "string") return "unknown"
  const id = aaguid.toLowerCase()
  if (id === ZERO_AAGUID) return "not_reported"
  if (!UUID.test(id)) return "unknown"
  if (Object.hasOwn(PROVIDERS, id)) return PROVIDERS[id]!.slug
  return SECURITY_KEY_AAGUIDS.has(id) ? "yubikey" : "other"
}

/**
 * Which refusal a rejected id deserves. The class decides the gate, but the copy follows the id:
 * a browser that named a security key while withholding its transports is classed as a phone, and
 * telling that user which managers work sends them nowhere. They are holding a key, so the key's
 * wording is the one that helps.
 */
export function refusalKindFor(
  aaguid: string | undefined,
  securityKey: boolean,
): "manager" | "security-key" {
  if (securityKey) return "security-key"
  return aaguid && SECURITY_KEY_AAGUIDS.has(aaguid.toLowerCase()) ? "security-key" : "manager"
}

/** Where a creation was answered, for a manager admitted on some routes only. */
export type CreationRoute = {
  posture: DevicePosture
  attachment: PasskeyAttachment | undefined
  userAgent: UserAgentInfo | undefined
}

/**
 * The one route Samsung Pass is admitted on: its own Android phone, in any browser. Over QR it
 * failed for a tester's Mac, in Safari and in Chrome. Measured in Chrome on the phone; other
 * Android browsers reach the same Samsung Pass and are admitted without a run of their own.
 */
export function samsungPassRouteAdmitted({
  posture,
  attachment,
  userAgent,
}: CreationRoute): boolean {
  return posture === "phone" && attachment === "platform" && userAgent?.osFamily === "android"
}

/**
 * Whether a reported id may create a wallet, judged against the class that answered. `extra`
 * admits ids beyond the measured set and exists for the browser-test build, whose virtual
 * authenticator reports a fixed id; production passes none. `route` admits Samsung Pass on its one
 * route; without one it is refused.
 */
export function providerAllowed(
  aaguid: string | undefined,
  securityKey: boolean,
  extra: readonly string[] = [],
  route?: CreationRoute,
): boolean {
  if (!aaguid) return true
  const id = aaguid.toLowerCase()
  if (id === ZERO_AAGUID) return true
  const measured = securityKey ? SECURITY_KEY_AAGUIDS : PASSKEY_MANAGER_AAGUIDS
  if (measured.has(id)) return true
  if (!securityKey && id === SAMSUNG_PASS_AAGUID && route && samsungPassRouteAdmitted(route)) {
    return true
  }
  return extra.some((allowed) => allowed.toLowerCase() === id)
}

/** The ids each manager a laptop may create on reports. */
export const LOCAL_MANAGER_AAGUIDS: Readonly<Record<LocalManager, readonly string[]>> = {
  "apple": APPLE_ICLOUD_AAGUIDS,
  "gpm": [GPM_AAGUID],
  "windows_hello": WINDOWS_HELLO_AAGUIDS,
  "1password": [ONEPASSWORD_AAGUID],
  "proton": [PROTON_PASS_AAGUID],
}

/** The manager a laptop may create on that reports this id, when one does. */
export function localManagerFor(aaguid: string | undefined): LocalManager | undefined {
  const id = aaguid?.toLowerCase()
  if (id === undefined) return undefined
  return (Object.keys(LOCAL_MANAGER_AAGUIDS) as LocalManager[]).find((m) =>
    LOCAL_MANAGER_AAGUIDS[m].includes(id),
  )
}

export type LocalProviderVerdict = "admitted" | "apple" | "unnamed" | "unsupported"

/**
 * Whether a laptop's own passkey may create a wallet, judged after `providerAllowed` admitted the
 * id. Unlike the provider gate, this one is an allowlist and refuses a missing id: on this route
 * a zero id can be a manager whose local cell no other device reproduces, and nothing else
 * defends the binding. `managers` is the row's list; `extra` is the browser-test seam.
 */
export function localProviderVerdict(
  aaguid: string | undefined,
  managers: readonly LocalManager[],
  extra: readonly string[] = [],
): LocalProviderVerdict {
  if (!aaguid) return "unnamed"
  const id = aaguid.toLowerCase()
  if (id === ZERO_AAGUID) return "unnamed"
  if (extra.some((allowed) => allowed.toLowerCase() === id)) return "admitted"
  const manager = localManagerFor(id)
  if (manager && managers.includes(manager)) return "admitted"
  return manager === "apple" ? "apple" : "unsupported"
}

/**
 * Where Proton Pass may make the wallet's first passkey, beside `providerAllowed`, whose id-only
 * check cannot say it. On a laptop, only the sheet's Proton Pass pick (`extensionAllowed`) on a row
 * that names it: the whole row is handed down for every local pick, and the extension answers that
 * pick alone. On a phone, the device's own Proton Pass on every known OS. Never over QR. The backup table admits an unknown OS; a first passkey does not,
 * since nothing downstream can catch a wrong binding before the account exists.
 */
export function protonPassAdmitted(input: {
  posture: DevicePosture
  osFamily?: OsFamily
  localManagers?: readonly LocalManager[]
  extensionAllowed?: boolean
}): boolean {
  const { posture, osFamily, localManagers, extensionAllowed } = input
  if (posture === "laptop") {
    return extensionAllowed === true && (localManagers?.includes("proton") ?? false)
  }
  return osFamily !== undefined && osFamily !== "unknown"
}
