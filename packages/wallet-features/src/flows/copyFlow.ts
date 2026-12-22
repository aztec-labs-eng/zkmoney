import { memoryStore, type Page } from "@obsidion/front-core/headless"

const COPIED_MS = 2000

export interface CopyState {
  copied?: { key: string; until: number }
  failed: boolean
  latest: number
}

type CopyEvent =
  | { type: "begun"; copy: number }
  | { type: "landed"; key: string; at: number }
  | { type: "refused"; copy: number }
  | { type: "tick"; at: number }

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
  clock: Pick<Page, "now" | "seconds">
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
    async copy(key: string, text: string): Promise<boolean> {
      const copy = state.get().latest + 1
      dispatch({ type: "begun", copy })
      if (!(await write(text))) {
        dispatch({ type: "refused", copy })
        return false
      }
      dispatch({ type: "landed", key, at: clock.now() })
      if (!shown || shown.aborted) return true
      beat ??= clock.seconds.subscribe(() => {
        dispatch({ type: "tick", at: clock.seconds.get() })
        if (!state.get().copied) stop()
      })
      return true
    },
  }
}
