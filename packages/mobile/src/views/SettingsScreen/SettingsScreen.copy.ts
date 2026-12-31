import type { ThemeChoice } from "../../logic/appearance/appearance"
import type { UnlockMethod } from "../../logic/engineClient/engineClient"

export const copy = {
  back: "Back",
  title: "Settings",
  security: "Security",
  // Proposed copy, pending review: P4.3's row, under the card's title.
  protection: "Account protection",
  /**
   * Under the @tag, on an account with two passkeys: the one that logged in on this phone.
   * Proposed copy, pending review: ZKT-1226's 2.3.
   */
  loggedIn: {
    signUp: "Logged in with your sign-up passkey",
    backup: "Logged in with your backup passkey",
  },
  appearance: "Appearance",
  theme: "Theme",
  themes: { system: "System", light: "Light", dark: "Dark" } satisfies Record<ThemeChoice, string>,
  notifications: "Notifications",
  /** The switch, named as the phone's own setting that decides it. */
  showingWork: { ios: "Live Activities", android: "Payment notifications" },
  /** Under the switch: what it shows, and that the phone keeps the choice. */
  showingWorkNote: {
    ios: "Shows a payment's progress in the Dynamic Island and on the Lock Screen while you're away from zk.money. Your iPhone's Settings keep this choice.",
    android:
      "Shows payment progress and incoming activity while you're away. Managed in your phone's settings.",
  },
  /** iOS's switch for the payments the background check finds. Proposed copy, pending review. */
  notifying: "Payment notifications",
  notifyingNote:
    "Tells you about new payments, deposits and finished withdrawals while you're away from zk.money. Your iPhone's Settings keep this choice.",
  /** How often the phone checks for payments while the app is away. */
  checkEvery: "Check for payments",
  /** On iOS a choice is only the soonest: the phone picks the time. iOS's words, here and in the note, are proposed copy, pending review. */
  checkEveryChoices: {
    ios: {
      20: "At most every 20 minutes",
      60: "At most every hour",
      180: "At most every 3 hours",
    },
    android: { 20: "Every 20 minutes", 60: "Every hour", 180: "Every 3 hours" },
  },
  checkEveryNote: {
    ios: "Runs while Payment notifications is on. Your iPhone picks the exact time, often hours later, and stops checking if you swipe the app closed. Checking more often uses more battery.",
    android: "How often to sync wallet in the background. Faster uses more battery.",
  },
  // Proposed copy, pending review: the daily digest's switch and its caption.
  dailyDigest: "Daily summary",
  dailyDigestNote:
    "Each morning, a notification with your payments in and out and what your Savings earned the day before.",
  privacy: "Privacy",
  hideBalance: "Hide balance",
  usageData: "Share usage data",
  /** The switch, by how the phone checks its owner. */
  unlock: {
    faceID: "Unlock with Face ID",
    touchID: "Unlock with Touch ID",
    biometrics: "Unlock with fingerprint or face",
  } satisfies Record<UnlockMethod["kind"], string>,
  /** Under the switch: what it does, and what still asks for the passkey. */
  unlockNote:
    "Opens your wallet on this phone without your passkey. Sending money still asks for your passkey.",
  /**
   * The same with the multi-passkey flow, where a phone key may approve a payment in the passkey's
   * place. Proposed copy, pending review.
   */
  unlockNoteSecondKey:
    "Opens your wallet on this phone without your passkey. Sending money still asks you to confirm.",
  /** Under the switch, off, while the phone has none set up. */
  unlockSetUp: {
    faceID: "Set up Face ID in your iPhone's Settings to use this.",
    touchID: "Set up Touch ID in your iPhone's Settings to use this.",
    biometrics: "Set up a fingerprint in your phone's settings to use this.",
  } satisfies Record<UnlockMethod["kind"], string>,
  about: "About",
  network: "Network",
  version: "Version",
  /** The app's version and build, then the wallet page's build, when the page has posted it. */
  versionValue: (app: { version: string; build: string }, page?: string) =>
    `${app.version} (${app.build})` + (page ? `\nWallet page ${page}` : ""),
  faqs: "FAQs",
  followOnX: "Follow us on X",
  terms: "Terms and Conditions",
  privacyPolicy: "Privacy Policy",
}
