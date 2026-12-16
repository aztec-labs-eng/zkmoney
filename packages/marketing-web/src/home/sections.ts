import { mountOverview } from "./overview"
import { mountPrivacy } from "./privacy"
import { mountTags } from "./tags"
import { mountSend } from "./send"
import { mountReceive } from "./receive"
import { mountSavings } from "./savings"
import { mountInvest } from "./invest"
import { mountPasskeys } from "./passkeys"
import { mountOxide } from "./oxide"
import { mountStart } from "./start"
import { mountHow } from "./how"
import { mountFaq } from "./faq"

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
  how: mountHow,
  faq: mountFaq,
}
