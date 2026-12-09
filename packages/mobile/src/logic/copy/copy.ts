/**
 * The "Copied" beat, kept as wallet-features' copy flow keeps it for the web wallet: a copy puts
 * text on the clipboard and, once it lands, shows its key as copied until the beat ends. A button
 * passes its own key, so a sheet with two copy buttons shows the beat on the one pressed.
 */

/** How long a landed copy shows. */
export const COPIED_MS = 2000

export interface CopyState {
  /** The key of the copy that landed last, and the time its beat ends. */
  copied?: { key: string; until: number }
}

type CopyEvent = { type: "landed"; key: string; at: number } | { type: "tick"; at: number }

/** A copy that lands shows its key, and the beat ends on the first tick at or past its end. */
export function copyTransition(s: CopyState, e: CopyEvent): CopyState {
  switch (e.type) {
    case "landed":
      return { copied: { key: e.key, until: e.at + COPIED_MS } }
    case "tick":
      return s.copied && e.at >= s.copied.until ? {} : s
  }
}

/** The time the beat runs on, so a test can move it. */
export interface CopyClock {
  now(): number
  wait(ms: number): Promise<void>
}

/** A screen's copy buttons and the beat they show, as a screen reads them. */
export interface Copy {
  /** For `useSyncExternalStore`: the same object until a copy lands or its beat ends. */
  get(): CopyState
  subscribe(listener: () => void): () => void
  /** Puts `text` on the clipboard and shows `key` as copied: true when it landed. */
  copy(key: string, text: string): Promise<boolean>
}

export function createCopy({
  clock,
  write,
}: {
  clock: CopyClock
  /** Puts text on the clipboard: false when the phone refused it. */
  write: (text: string) => Promise<boolean>
}): Copy {
  let state: CopyState = {}
  const listeners = new Set<() => void>()
  const dispatch = (event: CopyEvent) => {
    const next = copyTransition(state, event)
    if (next === state) return
    state = next
    for (const listener of listeners) listener()
  }
  return {
    get: () => state,
    subscribe(listener) {
      listeners.add(listener)
      return () => void listeners.delete(listener)
    },
    async copy(key, text) {
      if (!(await write(text))) return false
      dispatch({ type: "landed", key, at: clock.now() })
      void clock.wait(COPIED_MS).then(() => dispatch({ type: "tick", at: clock.now() }))
      return true
    },
  }
}
