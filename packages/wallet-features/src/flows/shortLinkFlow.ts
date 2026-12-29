import {
  memoryStore,
  shortLinkFragments,
  type Needs,
  type Page,
  type QueryState,
  type ReadonlyStore,
  type Ready,
} from "@obsidion/front-core/headless"

export interface ShortLinkInputs {
  /** Opens the full fragment the short link stands for. */
  open: (fragment: string) => void
}

export interface ShortLinkDeps<N extends Needs> {
  page: Pick<Page, "query">
  seed: Uint8Array
  /** The Services `find` reads with: the lookup waits until they are ready. */
  needs: N
  /** Reads the link's full fragment: undefined until its announce tx lands. */
  find: (seed: Uint8Array, signal: AbortSignal, ready: Ready<N>) => Promise<string | undefined>
  /** The words of an error that ends the lookup, or undefined for one read again. */
  refusal?: (error: unknown) => string | undefined
}

export interface ShortLinkFlow {
  /** The words of the error that ended the lookup. */
  refused: ReadonlyStore<string | undefined>
  /** The link was read and isn't on chain yet: its announce tx hasn't landed. */
  unpublished: ReadonlyStore<boolean>
  start(signal: AbortSignal): void
}

/**
 * A short link's screen. It reads the link's fragment while the screen shows, until the link's
 * announce tx lands, and opens the found fragment once. A refused lookup ends and keeps its words.
 */
export function openShortLinkFlow<N extends Needs>(
  { page, seed, needs, find, refusal }: ShortLinkDeps<N>,
  latest: () => ShortLinkInputs,
): ShortLinkFlow {
  const refused = memoryStore<string | undefined>(undefined)
  const unpublished = memoryStore(false)
  const entry = shortLinkFragments(page.query, needs, find)(seed)
  let opened = false
  /** Acts on a read that ends the lookup, and says whether it did. */
  const ended = (read: QueryState<string | undefined>): boolean => {
    if (read.status === "ready" && read.value !== undefined) {
      opened = true
      latest().open(read.value)
      return true
    }
    if (read.status === "ready") unpublished.set(true)
    const words = read.error === undefined ? undefined : refusal?.(read.error)
    if (words === undefined) return false
    refused.set(words)
    return true
  }
  return {
    refused: refused.readonly,
    unpublished: unpublished.readonly,
    start(signal) {
      if (opened || refused.get() !== undefined) return
      // Subscribing starts the load, which notifies before `subscribe` returns the stop.
      let stop: (() => void) | undefined
      const check = () => {
        if (stop && ended(entry.get())) stop()
      }
      stop = entry.subscribe(check)
      signal.addEventListener("abort", stop)
      check()
    },
  }
}
