import { mountOverview } from "./overview/overview"
import { mountPrivacy } from "./privacy/privacy"
import { mountTags } from "./tags/tags"
import { mountSend } from "./send/send"
import { mountReceive } from "./receive/receive"
import { mountSavings } from "./savings/savings"
import { mountInvest } from "./invest/invest"
import { mountPasskeys } from "./passkeys/passkeys"
import { mountOxide } from "./oxide/oxide"
import { mountStart } from "./start/start"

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
  start: mountStart,
}
