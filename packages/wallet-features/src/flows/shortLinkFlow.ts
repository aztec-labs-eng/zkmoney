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
  open: (fragment: string) => void
}

export interface ShortLinkDeps<N extends Needs> {
  page: Pick<Page, "query">
  seed: Uint8Array
  needs: N
  find: (seed: Uint8Array, signal: AbortSignal, ready: Ready<N>) => Promise<string | undefined>
  refusal?: (error: unknown) => string | undefined
}

export interface ShortLinkFlow {
  refused: ReadonlyStore<string | undefined>
  unpublished: ReadonlyStore<boolean>
  start(signal: AbortSignal): void
}

export function openShortLinkFlow<N extends Needs>(
  { page, seed, needs, find, refusal }: ShortLinkDeps<N>,
  latest: () => ShortLinkInputs,
): ShortLinkFlow {
  const refused = memoryStore<string | undefined>(undefined)
  const unpublished = memoryStore(false)
  const entry = shortLinkFragments(page.query, needs, find)(seed)
  let opened = false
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
