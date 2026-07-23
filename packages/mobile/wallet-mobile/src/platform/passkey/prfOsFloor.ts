import { Platform } from "react-native"

/**
 * Minimum iOS version for WebAuthn PRF on the platform authenticator.
 *
 * Below iOS 18, `create`/`get` still SUCCEED but return **no PRF** (the
 * extension is unsupported) — so the wallet can't derive its MSK, and a passkey
 * would already exist with no client-side way to delete it (an orphan). On iOS
 * 18.0–18.3 PRF is present but its output can diverge (the same passkey can
 * yield different PRF outputs), which would derive a wrong MSK. 18.4 is the
 * first safe version, so the floor is `major.minor`. The app's deployment
 * target is also 18.4; this runtime gate is the backstop for builds installed
 * outside the store floor, and we gate *before* creating/recovering rather
 * than discovering the problem after.
 *
 * (The security-key path has a separate, higher floor — iOS 26.4 — enforced
 * natively in the react-native-passkey patch.)
 */
export const MIN_IOS_MAJOR_FOR_PRF = 18
export const MIN_IOS_MINOR_FOR_PRF = 4

/** iOS major version, or `undefined` when not iOS / unparseable. */
export function iosMajorVersion(): number | undefined {
  if (Platform.OS !== "ios") return undefined
  const major = parseInt(String(Platform.Version), 10)
  return Number.isNaN(major) ? undefined : major
}

/**
 * Whether the platform authenticator can do reliable WebAuthn PRF (iOS >= 18.4).
 * An unknown version returns `true` (don't block on a parse failure — the
 * absent-PRF check downstream is the backstop). Use this for a proactive
 * onboarding gate.
 */
export function isPlatformPrfSupported(): boolean {
  return iosVersionAtLeast(MIN_IOS_MAJOR_FOR_PRF, MIN_IOS_MINOR_FOR_PRF)
}

/** Throw a clear, user-facing error when the OS is below the PRF floor. */
export function assertPlatformPrfSupported(): void {
  if (isPlatformPrfSupported()) return
  const v = iosVersion()
  const actual = v ? `${v.major}.${v.minor}` : "unknown"
  throw new Error(
    `iOS ${MIN_IOS_MAJOR_FOR_PRF}.${MIN_IOS_MINOR_FOR_PRF} or later is required to create or recover ` +
      `a wallet — this device runs iOS ${actual}, where WebAuthn PRF (the wallet's key derivation) is ` +
      `unavailable or unreliable. Please update iOS and try again.`,
  )
}

/**
 * Minimum iOS version for WebAuthn PRF on a **security key** (hardware FIDO2).
 * The security-key PRF request/result classes first exist in iOS 26.4, so the
 * floor is `major.minor` (not major-only like the platform floor). The native
 * react-native-passkey patch gates on `#available(iOS 26.4, *)`; this JS floor
 * fails fast *before* the (two-gesture) ceremony so the user gets a clear
 * message instead of an opaque native failure after touching the key twice.
 */
export const MIN_IOS_MAJOR_FOR_SECURITY_KEY_PRF = 26
export const MIN_IOS_MINOR_FOR_SECURITY_KEY_PRF = 4

/**
 * iOS `{ major, minor }`, or `undefined` when not iOS / unparseable. Parses each
 * segment with `parseInt` so trailing build/beta noise (e.g. `"26.4 (23A340)"`,
 * `"26.4 beta"`) is tolerated, mirroring `iosMajorVersion`. A missing minor
 * segment is treated as `0` (`"26"` → `26.0`).
 */
function iosVersion(): { major: number; minor: number } | undefined {
  if (Platform.OS !== "ios") return undefined
  const parts = String(Platform.Version).split(".")
  const major = parseInt(parts[0], 10)
  if (Number.isNaN(major)) return undefined
  const minor = parseInt(parts[1] ?? "0", 10)
  return { major, minor: Number.isNaN(minor) ? 0 : minor }
}

/**
 * Whether the running iOS is at least `major.minor`. Unknown / off-iOS / an
 * unparseable version returns `true` (permissive — the native `#available` gate
 * is the ultimate backstop), consistent with the platform floor.
 */
export function iosVersionAtLeast(major: number, minor: number): boolean {
  const v = iosVersion()
  if (v === undefined) return true
  return v.major > major || (v.major === major && v.minor >= minor)
}

/** Whether the security-key authenticator can do WebAuthn PRF (iOS >= 26.4). */
export function isSecurityKeyPrfSupported(): boolean {
  return iosVersionAtLeast(MIN_IOS_MAJOR_FOR_SECURITY_KEY_PRF, MIN_IOS_MINOR_FOR_SECURITY_KEY_PRF)
}

/** Throw a clear, user-facing error when the OS is below the security-key PRF floor. */
export function assertSecurityKeyPrfSupported(): void {
  if (isSecurityKeyPrfSupported()) return
  const v = iosVersion()
  const actual = v ? `${v.major}.${v.minor}` : "unknown"
  throw new Error(
    `iOS ${MIN_IOS_MAJOR_FOR_SECURITY_KEY_PRF}.${MIN_IOS_MINOR_FOR_SECURITY_KEY_PRF} or later is required ` +
      `to create or recover a wallet with a security key — this device runs iOS ${actual}, where WebAuthn ` +
      `PRF on hardware security keys is unavailable. Update iOS, or use a passkey instead.`,
  )
}
