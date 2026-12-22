import type { PasskeyHint } from "../ceremony/passkeyCeremony.js"
import type { LocalManager } from "../rules/laptopCreation.js"
import { type UserAgentInfo, macosSyncedCopyReadsRight } from "../browser/userAgentInfo.js"

export const UNSUPPORTED_BROWSER_MESSAGE =
  "This browser doesn't support passkeys, or the browser features the wallet needs with them. " +
  "Use a recent version of Chrome, Safari, Edge or Firefox to create your account."

export type RefusalRow = { retry: boolean; part?: string; openInBrowser?: true }

export const REFUSAL_ROWS: Readonly<Record<string, RefusalRow>> = {
  "passkey.relatedOrigin": { retry: false },
  "passkey.phoneRequired": { retry: true },
  "passkey.localPasskeyRequired": { retry: true },
  "passkey.securityKeyRequired": { retry: true },
  "passkey.deviceBound": { retry: true },
  "passkey.creationIncomplete": { retry: true },
  "passkey.noPrf": { retry: true },
  "passkey.securityKeyNoPrf": { retry: true },
  "passkey.singleSalt": { retry: true },
  "passkey.providerUnsupported": { retry: true },
  "passkey.laptopRefused": { retry: true },
  "passkey.phoneUnreachable": { retry: false },
  "passkey.noWallet": { retry: true },
  "passkey.credentialRotated": { retry: false },
  "passkey.ambiguous": { retry: false },
}

export const REFUSAL_FALLBACK: RefusalRow = { retry: true }

export const IN_APP_BROWSER_REFUSAL = "InAppBrowser"

export const NO_AUTHENTICATOR_REFUSAL = "NoPlatformAuthenticator"

const IN_APP_ROW: RefusalRow = { retry: true, openInBrowser: true }

export const IN_APP_BROWSER_ROWS: Readonly<Record<string, RefusalRow>> = {
  NotSupportedError: IN_APP_ROW,
  [IN_APP_BROWSER_REFUSAL]: { ...IN_APP_ROW, retry: false },
  [NO_AUTHENTICATOR_REFUSAL]: IN_APP_ROW,
}

export const LEFTOVER_PASSKEY_COPY = {
  line: "A passkey may have been saved.",
  link: "How to delete it",
  anchor: "leftover-passkey",
} as const

export const APPLE_FLOOR_COPY = {
  link: "Why Apple Passwords didn't work here",
  anchor: "save-somewhere-else",
} as const

export const OPEN_IN_BROWSER_COPY = {
  open: "Open in browser",
  hint: "Or tap ⋯ in this app and choose Open in browser.",
  hintAlone: "Tap ⋯ in this app and choose Open in browser.",
  xMenu: "Or tap ⋮ next to the web address at the bottom, then Open in browser.",
  xMenuAlone: "Tap ⋮ next to the web address at the bottom, then Open in browser.",
  xCopy: "Or copy the link and open it in your browser.",
  copyLink: "Copy link",
  copied: "Copied",
  copiedStatus: "Link copied.",
  copyFailed: "Couldn't copy. Press and hold the address above to select and copy it.",
} as const

export const IN_APP_UP_FRONT_COPY = {
  title: "Passkeys don't work in this app's browser",
  line: "zk.money uses a passkey to create and open your account.",
} as const

export const UPDATE_CHROME_COPY = {
  maybeBefore: "If you're already in Chrome, update it from the ",
  maybeLink: "Play Store",
  maybeAfter: " and open this page again, or use another browser.",
} as const

export function refusalFor(
  key: string,
  extraRows?: Readonly<Record<string, RefusalRow>>,
): RefusalRow {
  return extraRows?.[key] ?? REFUSAL_ROWS[key] ?? REFUSAL_FALLBACK
}

export type StepsHero = { glyph: "phone" | "security-key"; title: string }

export type StepsRoute = { hint: PasskeyHint; label: string }

const USE_SECURITY_KEY = "Use a security key"
const USE_PHONE = "Use my phone"
export const SECURITY_KEY_NAME = "YubiKey 5, Trezor or Ledger security key"

export const PHONE_STEPS_COPY = {
  hero: { glyph: "phone", title: "Have your phone or security key ready" } as StepsHero,
  createSteps: [
    "Your new passkey will be saved on your phone or a security key.",
    "Choose one below, then follow your browser's prompts.",
  ],
  continueLabel: "Continue",
  title: "Scan QR code to create the passkey on your phone",
  supported: {
    label: "Supported passkeys",
    title: "Works with",
    providers: [
      "Apple Passwords",
      "Google Password Manager",
      "1Password",
      "Proton Pass",
      "Windows Hello on Windows 11",
      SECURITY_KEY_NAME,
    ],
    refused: "Other password managers aren't supported yet.",
  },
  docsLink: "How passkeys work on zk.money",
  extension:
    "If a password manager pops up on this computer, don't save the passkey there. Choose " +
    "another device or hardware key if it offers one.",
  routes: [
    { hint: "hybrid", label: "Show QR Code" },
    { hint: "security-key", label: USE_SECURITY_KEY },
  ] as readonly StepsRoute[],
  cancelLabel: "Cancel",
  noPhone: {
    hero: { glyph: "security-key", title: "Have your security key ready" } as StepsHero,
    createSteps: [
      "Plug in the security key that will hold your new passkey.",
      "Tap below, then follow your browser's prompts.",
    ],
    title: "Create account with your security key",
    detailsLabel: "About security keys",
    note:
      "Your security key keeps the only copy of your passkey, and there is no account recovery. " +
      "Add a backup passkey in Settings once you're in; until then, lose the key, lose the wallet.",
    models: "YubiKey 5 series, Trezor and Ledger keys are supported today",
    back: USE_PHONE,
    routes: [{ hint: "security-key", label: "Use security key" }] as readonly StepsRoute[],
    caption:
      "This computer can't reach a phone, so a security key is the only passkey it can use, and a " +
      "key keeps the only copy of what it holds. If a phone holds your passkey, open zk.money on a " +
      "computer that can reach it.",
  },
  local: {
    title: "Create your passkey",
    docs: { label: "How passkeys work on zk.money", anchor: "which-passkeys-work" },
    pickOnePassword: "When your browser asks where to save the passkey, pick 1Password.",
    noOnePasswordHere: "If the Mac doesn't offer 1Password, use your phone.",
    installExtension: "To use 1Password, install its browser extension and reload this page.",
    unfinished: "Setup didn't finish. Try again, or use your phone.",
    unfinishedElsewhere: "Setup didn't finish. Try again.",
    blocked:
      "Your browser didn't open a passkey prompt. Close any passkey window open in another tab or " +
      "browser, then try again.",
    blockedAgain:
      "Your browser still didn't open a passkey prompt. Close any passkey window open in another " +
      "tab or browser, then try again, or try another browser.",
    extension: "If a password manager pops up, dismiss it and use your browser's own prompt.",
    refusedOften: "Failed to save passkey. Please use one of the supported password managers.",
    steered: {
      phone: "A passkey zk.money can't use keeps being saved here, so the phone comes first.",
      key: "A passkey zk.money can't use keeps being saved here, so the security key comes first.",
    },
  },
  chromeTip: {
    lead: "Chrome recommended.",
    gpm: "It can save the passkey on this computer, with no QR code.",
  },
} as const

export const CHROME_REFUSAL_COPY = "Or sign up in Chrome and save it in Google Password Manager."

export const SUPPORTED_NAMES: Readonly<Record<LocalManager, string>> = {
  "apple": "Apple Passwords",
  "gpm": "Google Password Manager",
  "windows_hello": "Windows Hello",
  "1password": "1Password",
  "proton": "Proton Pass",
}

export type SupportedCopy = {
  label: string
  title: string
  providers: readonly string[]
  refused: string
}

export const PHONE_HELP_COPY = {
  quick: {
    title: "Create your passkey with your phone",
    body: "The next prompt shows a QR code. Scan it with your phone's camera to save your passkey there.",
  },
  slow: {
    title: "Your phone didn't connect",
    body:
      "Check that Bluetooth is on for this computer and your phone, and that your phone is " +
      "online, then try again.",
  },
  noPhone: {
    title: "Sign up on your phone instead?",
    body:
      "This computer can't reach a phone, so here it can only use a security key. If you don't " +
      "have one, open zk.money on your phone and sign up there.",
    retry: "Try again with my security key",
  },
  extensionTitle: "That didn't finish",
  tryAgain: "Try again",
  phoneLink: "Sign up on your phone instead",
  securityKey: USE_SECURITY_KEY,
  link: {
    title: "Sign up on your phone",
    body: "Scan this code with your phone's camera to open zk.money there.",
    inviteKept: "Your invite is kept.",
    qrLabel: "QR code that opens zk.money on your phone",
  },
  question: {
    title: "What happened?",
    placeholder: "Pick one (optional)",
    answers: [
      { value: "no_phone", label: "Didn't have my phone" },
      { value: "no_bluetooth", label: "Bluetooth is off or missing" },
      { value: "windows_hello", label: "Windows asked for Windows Hello / PIN", windowsOnly: true },
      { value: "phone_failed", label: "Phone didn't connect" },
      { value: "other", label: "Something else" },
    ],
    thanks: "Thanks.",
  },
} as const

export const SIGN_UP_SHEET_COPY = {
  title: PHONE_STEPS_COPY.local.title,
  pickerLabel: "Where should your passkey live?",
  continueLabel: PHONE_STEPS_COPY.continueLabel,
  onePassword: {
    label: "1Password",
    description: "Saved by the 1Password extension in this browser",
  },
  proton: {
    label: "Proton Pass",
    description: "Saved by the Proton Pass extension in this browser",
    warning: {
      label: "About Proton Pass",
      note:
        "Your passkey works on this computer through Proton Pass's extension, and on your phone " +
        "with the Proton Pass app. On an iPhone, update the app to version 1.23 or later.",
    },
  },
  extensionWarning:
    "Unsupported browser extension detected! If it opens its own pop-up, close it and use the " +
    "native passkey prompt.",
  computer: {
    label: "This computer",
    macLabel: "This Mac",
    savedIn: "Saved in",
    macWindow: "Saved in 1Password through your Mac's passkey window",
    windows10:
      "On Windows 10, Windows Hello can't hold your passkey. When Chrome asks where to save it, " +
      "pick Google Password Manager.",
    edgeHello: "In Edge's prompt, choose Windows Hello, not Microsoft Password Manager.",
    helloWarning: {
      label: "About Windows Hello",
      note:
        "Windows Hello keeps your passkey on this computer only. Resetting Windows or moving to " +
        "a new computer deletes it, so add a backup passkey in Settings once you're in.",
    },
  },
  phone: {
    label: "Your phone",
    description: "Scan a QR code to save it on your phone",
    linkDescription: "Scan a QR code to sign up on your phone",
  },
  key: {
    label: "Security key",
    description: "A YubiKey 5, Trezor or Ledger you plug in or tap",
    noPhone: "This computer can't reach a phone.",
  },
  phoneOrKey: {
    label: "Your phone or a security key",
    description: "Your browser shows a QR code for your phone, and a security-key option",
    windows:
      'In the next prompt, choose "iPhone, iPad or Android device" for your phone, or "Security ' +
      'key", not Windows Hello.',
  },
  keyWarning: {
    label: PHONE_STEPS_COPY.noPhone.detailsLabel,
    note: PHONE_STEPS_COPY.noPhone.note,
    models: PHONE_STEPS_COPY.noPhone.models,
  },
} as const

export const BACKUP_ADD_SHEET_COPY = {
  pickerLabel: "Where should your backup live?",
  pickerLead: {
    named: "Keep it apart from {manager}, where your sign-up passkey is.",
    unnamed: "Keep it apart from where your sign-up passkey is.",
  },
  recommended: "Recommended",
  managersLink: {
    label: "Which passkey managers work?",
    anchor: PHONE_STEPS_COPY.local.docs.anchor,
  },
  proton: { label: "Proton Pass", description: "Saved in Proton Pass" },
  manager: {
    label: "Another password manager",
    named: "Like 1Password. Not {manager}.",
    notNamed: "Not {manager}.",
    unnamed: "Like 1Password.",
  },
  phone: {
    description:
      "Scan a QR code and save it to Apple Passwords, Google Password Manager or 1Password.",
  },
  phoneOrKey: { description: "Scan a QR code and save it on your phone, or use a security key." },
  key: { description: SIGN_UP_SHEET_COPY.key.description },
  keyWarning: {
    label: PHONE_STEPS_COPY.noPhone.detailsLabel,
    note:
      "Your security key keeps the only copy of this backup passkey. Lose the key and the backup " +
      "is gone; your other passkey still opens the wallet.",
    models: PHONE_STEPS_COPY.noPhone.models,
  },
} as const

export const SIGN_IN_SHEET_COPY = {
  title: "Sign in",
  subtitle: "Continue with the passkey you made when you signed up.",
  continueLabel: "Continue",
  cancelLabel: "Cancel",
} as const

export const MISMATCH_ROWS: Readonly<Record<"wrong-key" | "not-reproduced", RefusalRow>> = {
  "wrong-key": { retry: false },
  "not-reproduced": { retry: true },
}

const MAC_UPDATE_FIXED = "later versions fixed this on the Macs we tested."

export const MAC_UPDATE_COPY = {
  below: `Updating macOS is worth a try: ${MAC_UPDATE_FIXED}`,
  unknown: `If this Mac isn't on the latest macOS, updating it is worth a try: ${MAC_UPDATE_FIXED}`,
} as const

export type MacUpdateAdvice = keyof typeof MAC_UPDATE_COPY

export function macUpdateAdviceFor(ua: UserAgentInfo): MacUpdateAdvice | undefined {
  if (ua.osFamily !== "macos") return undefined
  if (!ua.osVersionFromHints) return "unknown"
  return macosSyncedCopyReadsRight(ua.osVersionReported) ? undefined : "below"
}

export const MAC_WRONG_KEY_ROW: RefusalRow = { retry: false }

export const APPROVE_AGAIN_COPY = {
  title: "One more approval",
  body: "On a new browser, your passkey has to approve twice so the wallet can be sure it has the right key. Approve once more to finish signing in.",
  continueLabel: "Continue",
  cancelLabel: "Cancel",
} as const

export type ExtensionAdvice = "use" | "install"

const WINDOWS_PASSKEY_WINDOW =
  "If 1Password answered in the Windows passkey window, it can't give zk.money the key it needs " +
  "there."

export const EXTENSION_ADVICE_COPY: Readonly<Record<ExtensionAdvice, string>> = {
  use: `${WINDOWS_PASSKEY_WINDOW} Use the 1Password browser extension's pop-up instead.`,
  install:
    `${WINDOWS_PASSKEY_WINDOW} Install or turn on the 1Password browser extension, reload this ` +
    "page, and use its pop-up.",
}
