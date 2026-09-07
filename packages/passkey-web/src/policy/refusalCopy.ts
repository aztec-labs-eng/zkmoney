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
  UnsupportedProviderError: { title: "That passkey manager isn't supported", retry: true },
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

/** The two things a laptop user does next, shown before every phone ceremony. */
export const PHONE_STEPS_COPY = {
  steps: ["Open your phone.", "Scan the QR code with the phone that holds your passkey."],
  caption:
    "Transactions are approved with your passkey: on this computer when it holds a synced copy, " +
    "otherwise on your phone.",
  continueLabel: "Continue with your phone",
  cancelLabel: "Cancel",
  /** Replaces the steps above where the browser reports no way to reach another device. */
  noPhone: {
    steps: ["Plug in your security key.", "Choose it in the browser's passkey sheet."],
    caption:
      "This computer can't reach another device, so use a security key. It holds the only copy " +
      "of the key to this wallet: lose the key and the wallet goes with it.",
    continueLabel: "Continue with your security key",
  },
} as const

/** A warning, never a block, for a phone whose browser claims an iOS below the passkey floor. */
export const IOS_FLOOR_COPY =
  "Passkeys on iOS before 18.4 had a known bug in this step. If it fails, check Settings for an " +
  "iOS update and try again."
