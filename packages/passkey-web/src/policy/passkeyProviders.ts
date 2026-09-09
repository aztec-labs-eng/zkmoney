import {
  APPLE_ICLOUD_AAGUID,
  GPM_AAGUID,
  ONEPASSWORD_AAGUID,
  SECURITY_KEY_AAGUIDS,
  YUBIKEY_5_NFC_AAGUID,
  YUBIKEY_5_SERIES_AAGUID,
  YUBIKEY_5_SERIES_NFC_AAGUID,
  YUBIKEY_5_USB_A_AAGUID,
  YUBIKEY_5_USB_C_AAGUID,
  ZERO_AAGUID,
} from "@obsidion/core/constants"

/**
 * Which passkey providers may create a wallet, and what to call the ones that may not.
 *
 * Only providers measured on the routes the wallet uses are admitted, the same set the mobile app
 * accepts, and every other reported id is refused at creation even when it returns key material:
 * how an unmeasured provider derives that material is unknown, and a wallet bound to it may be one
 * no other browser can ever reproduce. A security key is checked against the key set and a phone
 * passkey against the managers, so a class and an id that contradict each other are refused too.
 *
 * An absent or all-zero id passes either check. iCloud reports zeros on iOS and Chromium zeros
 * every security key's, so refusing a missing id would refuse two of the providers we support. The
 * id is self-reported under `attestation: "none"` and is steering, never a security control; the
 * backup, PRF and route gates are what actually defend the account.
 */
export const PASSKEY_MANAGER_AAGUIDS: ReadonlySet<string> = new Set([
  APPLE_ICLOUD_AAGUID,
  GPM_AAGUID,
  ONEPASSWORD_AAGUID,
])

/** The id Chromium's virtual authenticators report, which the wallet's browser-test build admits. */
export const CHROMIUM_VIRTUAL_AUTHENTICATOR_AAGUID = "01020304-0506-0708-0102-030405060708"

/**
 * Display names for the providers a refusal might have to name. Best-effort: an id absent here
 * yields generic copy rather than an invented name. The mobile app keeps its own copy of this
 * table until the two are merged.
 */
const PROVIDER_NAMES: Readonly<Record<string, string>> = {
  "adce0002-35bc-c60a-648b-0b25f1f05503": "Chrome",
  [APPLE_ICLOUD_AAGUID]: "iCloud Keychain",
  "dd4ec289-e01d-41c9-bb89-70fa845d4bf2": "iCloud Keychain (managed)",
  [GPM_AAGUID]: "Google Password Manager",
  "08987058-cadc-4b81-b6e1-30de50dcbe96": "Windows Hello",
  "9ddd1817-af5a-4672-a2b9-3e3dd95000a9": "Windows Hello",
  "6028b017-b1d4-4c02-b4b3-afcdafc96bb2": "Windows Hello",
  [ONEPASSWORD_AAGUID]: "1Password",
  "d548826e-79b4-db40-a3d8-11116f7e8349": "Bitwarden",
  "b84e4048-15dc-4dd0-8640-f4f60813c8af": "NordPass",
  [YUBIKEY_5_USB_A_AAGUID]: "YubiKey 5 USB-A",
  [YUBIKEY_5_USB_C_AAGUID]: "YubiKey 5 USB-C",
  [YUBIKEY_5_NFC_AAGUID]: "YubiKey 5 NFC",
  [YUBIKEY_5_SERIES_NFC_AAGUID]: "YubiKey 5 NFC",
  [YUBIKEY_5_SERIES_AAGUID]: "YubiKey 5 series",
  "f8a011f3-8c0a-4d15-8006-17111f9edc7d": "Security Key by Yubico",
  "531126d6-e717-415c-9320-3d9aa6981239": "Dashlane",
  "50726f74-6f6e-5061-7373-50726f746f6e": "Proton Pass",
  "53414d53-554e-4700-0000-000000000000": "Samsung Pass",
}

/** A provider's name for a refusal message; undefined where naming one would be a guess. */
export function providerNameFor(aaguid: string | undefined): string | undefined {
  if (!aaguid) return undefined
  const id = aaguid.toLowerCase()
  if (id === ZERO_AAGUID) return undefined
  return PROVIDER_NAMES[id]
}

/**
 * Which refusal a rejected id deserves. The class decides the gate, but the copy follows the id:
 * a browser that named a security key while withholding its transports is classed as a phone, and
 * telling that user to delete a passkey from a manager they never used sends them nowhere. The
 * orphan is on the key either way, so the key's wording is the one that helps.
 */
export function refusalKindFor(
  aaguid: string | undefined,
  securityKey: boolean,
): "manager" | "security-key" {
  if (securityKey) return "security-key"
  return aaguid && SECURITY_KEY_AAGUIDS.has(aaguid.toLowerCase()) ? "security-key" : "manager"
}

/**
 * Whether a reported id may create a wallet, judged against the class that answered. `extra`
 * admits ids beyond the measured set and exists for the browser-test build, whose virtual
 * authenticator reports a fixed id; production passes none.
 */
export function providerAllowed(
  aaguid: string | undefined,
  securityKey: boolean,
  extra: readonly string[] = [],
): boolean {
  if (!aaguid) return true
  const id = aaguid.toLowerCase()
  if (id === ZERO_AAGUID) return true
  const measured = securityKey ? SECURITY_KEY_AAGUIDS : PASSKEY_MANAGER_AAGUIDS
  if (measured.has(id)) return true
  return extra.some((allowed) => allowed.toLowerCase() === id)
}
