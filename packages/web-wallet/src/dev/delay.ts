import { clockPasses, type Page } from "@obsidion/front-core"

export const delay = (clock: Pick<Page, "now" | "seconds">, ms: number) =>
  clockPasses(clock.seconds, clock.now() + ms)
