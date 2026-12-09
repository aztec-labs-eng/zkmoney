/**
 * The "Copied" beat. A copy puts text on the clipboard and, once it lands, shows its key as copied
 * until the beat ends on the page's clock. A screen with one copy button passes one key, and a list
 * passes the row's id, so the beat shows on the one row that was clicked.
 */
import { memoryStore, type Page } from "@obsidion/front-core/headless"

/** How long a landed copy shows; the beat ends on the first tick of the page's clock after it. */
const COPIED_MS = 2000

export interface CopyState {
  /** The key of the copy that landed last, and the page time its beat ends. */
  copied?: { key: string; until: number }
  /** The latest copy was refused, so nothing it asked for is on the clipboard. */
  failed: boolean
  /** The number of the latest copy begun: only that copy can report a refusal. */
  latest: number
}

type CopyEvent =
  | { type: "begun"; copy: number }
  | { type: "landed"; key: string; at: number }
  | { type: "refused"; copy: number }
  | { type: "tick"; at: number }

/** Any copy that lands clears the failure, and only the latest copy can report one. */
function copyTransition(s: CopyState, e: CopyEvent): CopyState {
  switch (e.type) {
    case "begun":
      return { ...s, failed: false, latest: e.copy }
    case "landed":
      return { ...s, failed: false, copied: { key: e.key, until: e.at + COPIED_MS } }
    case "refused":
      return e.copy === s.latest ? { ...s, failed: true } : s
    case "tick":
      return s.copied && e.at >= s.copied.until ? { ...s, copied: undefined } : s
  }
}

export function openCopyFlow({
  clock,
  write,
}: {
  /** The page's clock, which ends the beat. */
  clock: Pick<Page, "now" | "seconds">
  /** Puts text on the clipboard: false when the platform refused it, which is ordinary. */
  write: (text: string) => Promise<boolean>
}) {
  const state = memoryStore<CopyState>({ failed: false, latest: 0 })
  const dispatch = (event: CopyEvent) => state.set(copyTransition(state.get(), event))
  let shown: AbortSignal | undefined
  let beat: (() => void) | undefined
  const stop = () => {
    beat?.()
    beat = undefined
  }

  return {
    state: state.readonly,
    start(signal: AbortSignal) {
      shown = signal
      signal.addEventListener("abort", stop, { once: true })
    },
    /** Puts `text` on the clipboard and shows `key` as copied: true when it landed. */
    async copy(key: string, text: string): Promise<boolean> {
      const copy = state.get().latest + 1
      dispatch({ type: "begun", copy })
      if (!(await write(text))) {
        dispatch({ type: "refused", copy })
        return false
      }
      dispatch({ type: "landed", key, at: clock.now() })
      // The screen going drops the beat.
      if (!shown || shown.aborted) return true
      beat ??= clock.seconds.subscribe(() => {
        dispatch({ type: "tick", at: clock.seconds.get() })
        if (!state.get().copied) stop()
      })
      return true
    },
  }
}
