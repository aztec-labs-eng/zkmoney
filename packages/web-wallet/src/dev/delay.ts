import { clockPasses, type Page } from "@obsidion/front-core"

/** A mock's fake latency on the page's clock, so its loading frame shows. It ends on a whole second. */
export const delay = (clock: Pick<Page, "now" | "seconds">, ms: number) =>
  clockPasses(clock.seconds, clock.now() + ms)
