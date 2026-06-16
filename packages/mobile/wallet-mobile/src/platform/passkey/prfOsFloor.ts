import { Platform } from "react-native"

/**
 * Minimum iOS **major** version for WebAuthn PRF on the platform authenticator.
 *
 * Below iOS 18, `create`/`get` still SUCCEED but return **no PRF** (the
 * extension is unsupported) — so the wallet can't derive its MSK, and a passkey
 * would already exist with no client-side way to delete it (an orphan). We
 * therefore gate *before* creating/recovering rather than discovering it after.
 *
 * (The security-key path has a separate, higher floor — iOS 26.4 — enforced
 * natively in the react-native-passkey patch.)
 */
export const MIN_IOS_MAJOR_FOR_PRF = 18

/** iOS major version, or `undefined` when not iOS / unparseable. */
export function iosMajorVersion(): number | undefined {
  if (Platform.OS !== "ios") return undefined
  const major = parseInt(String(Platform.Version), 10)
  return Number.isNaN(major) ? undefined : major
}

/**
 * Whether the platform authenticator can do WebAuthn PRF (iOS >= 18). An unknown
 * version returns `true` (don't block on a parse failure — the absent-PRF check
 * downstream is the backstop). Use this for a proactive onboarding gate.
 */
export function isPlatformPrfSupported(): boolean {
  const major = iosMajorVersion()
  return major === undefined || major >= MIN_IOS_MAJOR_FOR_PRF
}

/** Throw a clear, user-facing error when the OS is below the PRF floor. */
export function assertPlatformPrfSupported(): void {
  const major = iosMajorVersion()
  if (major !== undefined && major < MIN_IOS_MAJOR_FOR_PRF) {
    throw new Error(
      `iOS ${MIN_IOS_MAJOR_FOR_PRF} or later is required to create or recover a wallet — ` +
        `this device runs iOS ${major}, where WebAuthn PRF (the wallet's key derivation) is ` +
        `unavailable. Please update iOS and try again.`,
    )
  }
}
