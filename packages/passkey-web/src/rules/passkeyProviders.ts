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

export const PASSKEY_MANAGER_AAGUIDS: ReadonlySet<string> = new Set([
  ...APPLE_ICLOUD_AAGUIDS,
  GPM_AAGUID,
  ONEPASSWORD_AAGUID,
])

export const SAMSUNG_PASS_AAGUID = "53414d53-554e-4700-0000-000000000000"

export const CHROMIUM_VIRTUAL_AUTHENTICATOR_AAGUID = "01020304-0506-0708-0102-030405060708"

export const WINDOWS_HELLO = "Windows Hello"

const WINDOWS_HELLO_AAGUIDS = [
  "08987058-cadc-4b81-b6e1-30de50dcbe96",
  "9ddd1817-af5a-4672-a2b9-3e3dd95000a9",
  "6028b017-b1d4-4c02-b4b3-afcdafc96bb2",
] as const

export const PROTON_PASS = "Proton Pass"

export const PROTON_PASS_AAGUID = "50726f74-6f6e-5061-7373-50726f746f6e"

const PROVIDERS: Readonly<Record<string, { name: string; slug: PasskeyProvider }>> = {
  "adce0002-35bc-c60a-648b-0b25f1f05503": { name: "Chrome", slug: "chrome_profile" },
  "b5397666-4885-aa6b-cebf-e52262a439a2": { name: "Brave", slug: "chromium_profile" },
  ...Object.fromEntries(
    APPLE_ICLOUD_AAGUIDS.map((id) => [
      id,
      { name: "Apple Passwords", slug: "icloud_keychain" as const },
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
  "d3452668-01fd-4c12-926c-83a4204853aa": {
    name: "Microsoft Password Manager",
    slug: "microsoft_password_manager",
  },
}

export function providerNameFor(aaguid: string | undefined): string | undefined {
  if (!aaguid) return undefined
  const id = aaguid.toLowerCase()
  if (id === ZERO_AAGUID) return undefined
  if (Object.hasOwn(PROVIDERS, id)) return PROVIDERS[id]!.name
  return SECURITY_KEY_AAGUIDS.has(id) ? "YubiKey" : undefined
}

export const NEVER_STORES_CREDENTIAL_AAGUIDS: ReadonlySet<string> = new Set(LEDGER_AAGUIDS)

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

export function isNonDiscoverable(created: {
  discoverable?: boolean
  aaguid?: string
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
  const appleZeroId =
    created.attestedAaguid?.toLowerCase() === ZERO_AAGUID &&
    created.authenticatorAttachment === "platform" &&
    (created.osFamily === "ios" || created.osFamily === "macos")
  return !appleZeroId
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/

export function providerSlugFor(aaguid: string | undefined): PasskeyProvider {
  if (typeof aaguid !== "string") return "unknown"
  const id = aaguid.toLowerCase()
  if (id === ZERO_AAGUID) return "not_reported"
  if (!UUID.test(id)) return "unknown"
  if (Object.hasOwn(PROVIDERS, id)) return PROVIDERS[id]!.slug
  return SECURITY_KEY_AAGUIDS.has(id) ? "yubikey" : "other"
}

export function refusalKindFor(
  aaguid: string | undefined,
  securityKey: boolean,
): "manager" | "security-key" {
  if (securityKey) return "security-key"
  return aaguid && SECURITY_KEY_AAGUIDS.has(aaguid.toLowerCase()) ? "security-key" : "manager"
}

export type CreationRoute = {
  posture: DevicePosture
  attachment: PasskeyAttachment | undefined
  userAgent: UserAgentInfo | undefined
}

export function samsungPassRouteAdmitted({
  posture,
  attachment,
  userAgent,
}: CreationRoute): boolean {
  return posture === "phone" && attachment === "platform" && userAgent?.osFamily === "android"
}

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

export const LOCAL_MANAGER_AAGUIDS: Readonly<Record<LocalManager, readonly string[]>> = {
  "apple": APPLE_ICLOUD_AAGUIDS,
  "gpm": [GPM_AAGUID],
  "windows_hello": WINDOWS_HELLO_AAGUIDS,
  "1password": [ONEPASSWORD_AAGUID],
  "proton": [PROTON_PASS_AAGUID],
}

export function localManagerFor(aaguid: string | undefined): LocalManager | undefined {
  const id = aaguid?.toLowerCase()
  if (id === undefined) return undefined
  return (Object.keys(LOCAL_MANAGER_AAGUIDS) as LocalManager[]).find((m) =>
    LOCAL_MANAGER_AAGUIDS[m].includes(id),
  )
}

export type LocalProviderVerdict = "admitted" | "apple" | "unnamed" | "unsupported"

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
