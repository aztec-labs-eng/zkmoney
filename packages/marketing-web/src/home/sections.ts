import { mountOverview } from "./overview/overview"
import { mountPrivacy } from "./privacy/privacy"
import { mountTags } from "./tags/tags"
import { mountSend } from "./send/send"
import { mountReceive } from "./receive/receive"
import { mountSavings } from "./savings/savings"
import { mountInvest } from "./invest/invest"
import { mountPasskeys } from "./passkeys/passkeys"
import { mountOxide } from "./oxide/oxide"

/** Each section's script, keyed by the section element's id. */
export const SECTION_MOUNTS: Record<string, (root: HTMLElement, reduceMotion: boolean) => void> = {
  overview: mountOverview,
  privacy: mountPrivacy,
  tags: mountTags,
  send: mountSend,
  receive: mountReceive,
  savings: mountSavings,
  invest: mountInvest,
  passkeys: mountPasskeys,
  oxide: mountOxide,
  // The tag picker carries the ENS normalizer, so it loads in its own chunk after the page.
  start: (root, reduceMotion) =>
    void import("./start/start").then((m) => m.mountStart(root, reduceMotion)),
}
