import type { ThemeChoice } from "../../logic/appearance/appearance"
import type { UnlockMethod } from "../../logic/engineClient/engineClient"

export const copy = {
  back: "Back",
  title: "Settings",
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
      "Shows a payment's progress in a notification while you're away from zk.money. Your phone's settings keep this choice.",
  },
  /** TEST ONLY: the switch for a server's silent pushes, and what it does under it. */
  backgroundChecks: "Check for payments while away",
  backgroundChecksNote:
    "A zk.money server asks iOS to wake zk.money a few times an hour to check for payments and notify you. The server gets this iPhone's push token and IP address, not your account.",
  /** TEST ONLY: how often the phone checks for payments while the app is away. */
  checkEvery: "Check for payments",
  checkEveryChoices: { 20: "Every 20 minutes", 60: "Every hour", 180: "Every 3 hours" },
  checkEveryNote:
    "How often your phone checks for payments, deposits and withdrawals while zk.money is in the background. Checking more often uses more battery. Your phone may still check less often.",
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
