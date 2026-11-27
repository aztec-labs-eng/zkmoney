import type { Background } from "@obsidion/mobile-ds"
import type { ThemeChoice } from "../../logic/appearance/appearance"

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
  security: "Security",
  askPasskey: "Ask for passkey on open",
  /** Under the switch: what off means, and what always asks. */
  askPasskeyNote:
    "When this is off, zk.money opens without your passkey while this phone has a screen lock. Sending money and creating paylinks always ask for your passkey.",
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
