import { clockPasses, type Page } from "@obsidion/front-core"
import type { CeremonyClock } from "@obsidion/passkey-web"

/** A passkey ceremony's clock: the Page's, each wait ending on the first tick at or past its time. */
export const ceremonyClock = (page: Pick<Page, "now" | "seconds">): CeremonyClock => ({
  now: page.now,
  wait: (ms, signal) => clockPasses(page.seconds, page.now() + ms, signal),
})
