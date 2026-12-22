import { clockPasses, type Page } from "@obsidion/front-core"
import type { CeremonyClock } from "@obsidion/passkey-web"

export const ceremonyClock = (page: Pick<Page, "now" | "seconds">): CeremonyClock => ({
  now: page.now,
  wait: (ms, signal) => clockPasses(page.seconds, page.now() + ms, signal),
})
