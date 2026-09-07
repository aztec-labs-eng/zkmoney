/**
 * Provider-failure steering: AAGUID → friendly provider name, and a pure
 * `kind`-keyed copy mapper that turns a {@link PasskeyCreateError} into the
 * user-facing message shown on the onboarding create screen.
 *
 * Pure (no React, no I/O) so it is fully unit-tested. The `credentialId` carried
 * on the error is NEVER serialized into the output (R3 hygiene). The
 * switch-to-supported option list is DERIVED from `mskPrf.ts`'s accepted
 * constants so it can't drift from what `pickPrfSlot` actually accepts (the
 * drift-guard test asserts every accepted AAGUID has a label here).
 */

import {
  APPLE_ICLOUD_AAGUID,
  GPM_AAGUID,
  ONEPASSWORD_AAGUID,
  SECURITY_KEY_AAGUIDS,
  YUBIKEY_5_NFC_AAGUID,
  YUBIKEY_5_SERIES_AAGUID,
  YUBIKEY_5_USB_A_AAGUID,
  YUBIKEY_5_USB_C_AAGUID,
  ZERO_AAGUID,
} from "@obsidion/core/constants"
import type { PasskeyCreateError } from "./passkeyCreateError"
import { normalizeAaguid } from "./mskPrf"

// ── AAGUID → friendly provider name ─────────────────────────────────────────
//
// Ported from prf-compat (`packages/probe/src/aaguids.ts`). Under
// `attestation:"none"` third-party providers surface their real AAGUID (only
// iCloud zeroes it), so we can usually name the offending provider. The
// all-zeros AAGUID is deliberately ABSENT (it resolves to `null` → generic copy;
// it's also iCloud-supported, so it never reaches the unsupported path).
// LastPass is not yet measured / not in this map → it falls to the generic path.
// Named ids are the ones policy code shares across packages (`@obsidion/core`); the literal
// entries are display names only this table knows.
const PROVIDER_NAMES: Record<string, string> = {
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
  "f8a011f3-8c0a-4d15-8006-17111f9edc7d": "Security Key by Yubico",
  [YUBIKEY_5_SERIES_AAGUID]: "YubiKey 5 series",
  "531126d6-e717-415c-9320-3d9aa6981239": "Dashlane",
  "50726f74-6f6e-5061-7373-50726f746f6e": "Proton Pass",
  "53414d53-554e-4700-0000-000000000000": "Samsung Pass",
}

/**
 * Resolve an AAGUID to a friendly provider name, or `null` when it's
 * absent/zeroed/unrecognized (the caller renders generic copy — never invent a
 * name). Tolerates any case/hyphenation via `normalizeAaguid`; a malformed
 * AAGUID also yields `null` rather than throwing (naming is best-effort).
 */
export function resolveProviderName(aaguid: string | null | undefined): string | null {
  if (!aaguid) return null
  let key: string
  try {
    key = normalizeAaguid(aaguid)
  } catch {
    return null
  }
  if (key === ZERO_AAGUID) return null
  return PROVIDER_NAMES[key] ?? null
}

// ── Supported-options steer (derived from mskPrf accepted constants) ─────────
//
// Friendly label for each ACCEPTED provider/authenticator, keyed by the mskPrf
// accepted constant. Single source of truth: the switch steer is built from
// these values, and the drift-guard test asserts EVERY accepted AAGUID
// (`ZERO`/`APPLE_ICLOUD`/`GPM`/`ONEPASSWORD` + `SECURITY_KEY_AAGUIDS`) has a
// label here — so the steer can't list a provider `pickPrfSlot` rejects, nor
// omit one it accepts.
const SUPPORTED_LABELS: ReadonlyMap<string, string> = new Map<string, string>([
  [ZERO_AAGUID, "iCloud Keychain"],
  [APPLE_ICLOUD_AAGUID, "iCloud Keychain"],
  [GPM_AAGUID, "Google Password Manager"],
  [ONEPASSWORD_AAGUID, "1Password"],
  ...[...SECURITY_KEY_AAGUIDS].map((a) => [a, "a YubiKey 5 security key"] as const),
])

/** The de-duplicated supported-options list (insertion order), for the switch steer. */
export const SUPPORTED_OPTIONS: readonly string[] = [...new Set(SUPPORTED_LABELS.values())]

/** Exposed for the drift-guard test: the accepted-AAGUID → label source of truth. */
export const SUPPORTED_AAGUID_LABELS = SUPPORTED_LABELS

/** "iCloud Keychain, Google Password Manager, 1Password, or a YubiKey 5 security key" */
function switchSteer(): string {
  const opts = SUPPORTED_OPTIONS
  if (opts.length === 1) return opts[0] as string
  return `${opts.slice(0, -1).join(", ")}, or ${opts[opts.length - 1]}`
}

// Orphan-removal reassurance, kind-appropriate. A password-manager orphan is
// removed in that app; a hardware-key orphan can't be (it lives on the key), so
// it points at a FIDO2 tool instead.
const PASSWORD_MANAGER_ORPHAN =
  " The unused passkey it saved can be removed from your password manager."
const SECURITY_KEY_ORPHAN =
  " The unused passkey it saved can be removed with YubiKey Manager or another FIDO2 tool."

/**
 * Map a {@link PasskeyCreateError} to user-facing onboarding copy. Pure and
 * kind-specific:
 * - `unsupported-provider` / `unsupported-security-key` → name (when resolvable)
 *   + SWITCH steer + kind-appropriate orphan line.
 * - `no-prf` / `unexpected` → RETRY (no provider-switch list, no orphan line —
 *   the provider was already accepted, so a retry reuses the slot).
 *
 * NEVER serializes `err.credentialId` or the raw AAGUID into the output.
 */
export function messageFor(err: PasskeyCreateError): string {
  switch (err.kind) {
    case "unsupported-provider": {
      const name = resolveProviderName(err.aaguid)
      const lead = name
        ? `${name} passkeys aren't supported yet.`
        : `This passkey provider isn't supported yet.`
      return `${lead} Try ${switchSteer()}.${PASSWORD_MANAGER_ORPHAN}`
    }
    case "unsupported-security-key":
      return `Only YubiKey 5 series security keys are supported today. Try ${switchSteer()}.${SECURITY_KEY_ORPHAN}`
    case "no-prf":
      return `Your passkey didn't return a key this time. Please try again.`
    case "unexpected":
      return `Something went wrong setting up your passkey. Please try again.`
  }
}
