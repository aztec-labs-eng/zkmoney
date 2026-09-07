import type { PhoneReach } from "./passkeyCapabilities.js"

/**
 * The words a screen shows for a refusal, the phone steps, and the iOS floor notice. Data only:
 * each consumer renders it with its own components, so both web fronts say the same thing.
 */

/** A refusal's title and whether another attempt can help; `message` replaces the error's own body. */
export type RefusalRow = { title: string; retry: boolean; message?: string }

/** One row per policy error, keyed by the error's stable name. */
export const REFUSAL_ROWS: Readonly<Record<string, RefusalRow>> = {
  // Named for both routes: a refusal is raised after the ceremony, where the browser's answer
  // about reaching a phone is no longer at hand, and both routes are open on every laptop.
  PhoneRequiredError: { title: "Use your phone or a security key", retry: true },
  LocalPasskeyRequiredError: { title: "Use this phone's own passkey", retry: true },
  DeviceBoundPasskeyError: { title: "This passkey can't be backed up", retry: true },
  NoPrfError: { title: "Try a different passkey manager", retry: true },
  SingleSaltProviderError: { title: "Try a different passkey manager", retry: true },
  UnsupportedProviderError: { title: "That passkey provider isn't supported", retry: true },
  PhoneUnreachableError: { title: "This browser can't reach your phone", retry: true },
  NoWalletForPasskeyError: { title: "No wallet for this passkey", retry: true },
  RotatedCredentialError: { title: "This passkey's key changed", retry: false },
  AmbiguousPasskeyError: { title: "Contact support", retry: false },
}

export const REFUSAL_FALLBACK: RefusalRow = { title: "Couldn't use this passkey", retry: true }

/** What a screen keeps of a refusal: the error's stable name and its own words. */
export type RefusalState = { name: string; message: string }

/** The row for an error; a consumer's `extraRows` add rows for its own errors or replace shared ones. */
export function refusalFor(
  error: { name: string },
  extraRows?: Readonly<Record<string, RefusalRow>>,
): RefusalRow {
  return extraRows?.[error.name] ?? REFUSAL_ROWS[error.name] ?? REFUSAL_FALLBACK
}

/** The device to fetch, drawn above the steps, and the line that says so for readers who skim. */
export type StepsHero = { glyph: "phone" | "security-key"; title: string }

/**
 * The two things a laptop user does next, shown before every ceremony. The passkey may live on a
 * phone or on a security key and the screens cannot tell which, so the steps name both routes
 * rather than send half the users after the wrong one.
 */
export const PHONE_STEPS_COPY = {
  hero: { glyph: "phone", title: "Have your phone or security key ready" } as StepsHero,
  steps: [
    "Get the passkey you signed up with: your phone, or your security key.",
    "Scan the QR code with the phone, or plug in the key and pick it in the browser's sheet.",
  ],
  caption:
    "Transactions are approved with your passkey: on this computer when it holds a synced copy, " +
    "otherwise on the phone or security key that holds it.",
  continueLabel: "Continue",
  cancelLabel: "Cancel",
  /**
   * Replaces the hero and steps above where the browser reports no route to a phone. It cannot know
   * whether this wallet's passkey is on a key or on a phone, so it says what to do in either case.
   */
  noPhone: {
    hero: { glyph: "security-key", title: "Have your security key ready" } as StepsHero,
    steps: [
      "Plug in the security key that holds your passkey.",
      "Choose it in the browser's passkey sheet.",
    ],
    caption:
      "This computer can't reach a phone, so a security key is the only passkey it can use, and a " +
      "key keeps the only copy of what it holds. If a phone holds your passkey, open zk.money on a " +
      "computer that can reach it.",
    continueLabel: "Continue with your security key",
  },
} as const

/**
 * The steps to show for what the browser said about reaching a phone. Both fronts call this rather
 * than matching on the reach themselves, so the two never drift.
 */
export const stepsCopyFor = (reach: PhoneReach) =>
  reach === "no-hybrid" ? PHONE_STEPS_COPY.noPhone : PHONE_STEPS_COPY

/** A warning, never a block, for a phone whose browser claims an iOS below the passkey floor. */
export const IOS_FLOOR_COPY =
  "Passkeys on iOS before 18.4 had a known bug in this step. If it fails, check Settings for an " +
  "iOS update and try again."
