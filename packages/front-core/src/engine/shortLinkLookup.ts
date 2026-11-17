import type { Pace } from "@obsidion/core/cadence"
import { logger } from "../utils/logger"
import { liveStore } from "./liveStore"
import type { ReadonlyStore } from "./store"

/** How often a short link that isn't on chain yet is looked up again. */
export const SHORT_LINK_RETRY_MS = 5_000

/**
 * How long a short link is looked up before it reads as not found. A sent tx lands within a slot
 * or two of 72 s, so ten minutes outlasts a run of missed slots, and a tx still out by then has
 * most likely been dropped.
 */
export const SHORT_LINK_GIVE_UP_MS = 10 * 60_000

/** Where a short link's lookup stands: `found` and `refused` are final, `notFound` may look again. */
export type ShortLinkLookup =
  | { status: "looking" }
  | { status: "found"; fragment: string }
  | { status: "refused"; error: unknown }
  | { status: "notFound" }

export interface ShortLinkLookupStore extends ReadonlyStore<ShortLinkLookup> {
  /** Once the lookup reads `notFound`, looks again from the start, the give-up clock included. */
  retry(): void
}

/**
 * A short link's full fragment, looked up every {@link SHORT_LINK_RETRY_MS} until the tx that
 * announced it lands. `resolve` answers undefined while the link is not on chain; an error that
 * `refused` accepts ends the lookup, and any other is retried. It reads `notFound` once
 * {@link SHORT_LINK_GIVE_UP_MS} pass without an answer. Works only while subscribed: the last
 * subscriber leaving stops it, and a lookup still looking starts again on the next subscribe.
 */
export function shortLinkLookup(
  { pace, now }: { pace: Pick<Pace, "after" | "mark">; now: () => number },
  resolve: () => Promise<string | undefined>,
  refused?: (error: unknown) => boolean,
): ShortLinkLookupStore {
  let again = () => {}
  const store: ReadonlyStore<ShortLinkLookup> = liveStore<ShortLinkLookup>(LOOKING, {
    whileSubscribed(set) {
      let stop = () => {}
      const look = () => {
        stop()
        set(LOOKING)
        const startedAt = now()
        let stopped = false
        let cancel = () => {}
        stop = () => {
          stopped = true
          cancel()
        }
        const attempt = async () => {
          const since = pace.mark()
          try {
            const fragment = await resolve()
            if (stopped) return
            if (fragment) return set({ status: "found", fragment })
          } catch (error) {
            if (stopped) return
            if (refused?.(error)) return set({ status: "refused", error })
            logger.warn("[short link] lookup failed:", error)
          }
          if (now() - startedAt >= SHORT_LINK_GIVE_UP_MS) return set({ status: "notFound" })
          cancel = pace.after(SHORT_LINK_RETRY_MS, () => void attempt(), since)
        }
        void attempt()
      }
      if (store.get().status === "looking") look()
      again = look
      return () => {
        stop()
        again = () => {}
      }
    },
  })
  return {
    ...store,
    retry: () => {
      if (store.get().status === "notFound") again()
    },
  }
}

const LOOKING: ShortLinkLookup = { status: "looking" }
