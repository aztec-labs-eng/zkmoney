import type { Background } from "@obsidion/mobile-ds"
import type { ThemeChoice } from "../../logic/appearance/appearance"
import type { UnlockMethod } from "../../logic/engineClient/engineClient"

export const copy = {
  back: "Back",
  title: "Settings",
  appearance: "Appearance",
  theme: "Theme",
  themes: { system: "System", light: "Light", dark: "Dark" } satisfies Record<ThemeChoice, string>,
  background: "Background",
  backgrounds: { flat: "Flat", film: "Film", fine: "Fine" } satisfies Record<Background, string>,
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
  /** In place of turning the switch off while the account's @tag registers. */
  unlockHeld: {
    title: "Keep this on for now",
    body: (tag?: string) =>
      `Your passkey can log you back in only once ${
        tag ? `@${tag}` : "your @tag"
      } registers with your first deposit. Until then, keep this on so this phone can open your wallet.`,
    ok: "OK",
  },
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
