import { memoryStore, type Page } from "@obsidion/front-core/headless"

const CHECK_SPIN_MS = 700
const CHECKED_MS = 1500

export type CheckAgainState = { phase: "idle" } | { phase: "spinning" | "checked"; until: number }

type CheckAgainEvent =
  | { type: "pressed"; at: number }
  | { type: "tick"; at: number; checking: boolean }

function checkAgainTransition(s: CheckAgainState, e: CheckAgainEvent): CheckAgainState {
  if (e.type === "pressed") return { phase: "spinning", until: e.at + CHECK_SPIN_MS }
  if (s.phase === "idle" || e.at < s.until) return s
  if (s.phase === "checked") return { phase: "idle" }
  return e.checking ? s : { phase: "checked", until: e.at + CHECKED_MS }
}

export interface CheckAgainInputs {
  checking: boolean
}

export function openCheckAgainFlow(
  { clock }: { clock: Pick<Page, "now" | "seconds"> },
  latest: () => CheckAgainInputs,
) {
  const state = memoryStore<CheckAgainState>({ phase: "idle" })
  const dispatch = (event: CheckAgainEvent) => state.set(checkAgainTransition(state.get(), event))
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
    press() {
      dispatch({ type: "pressed", at: clock.now() })
      if (!shown || shown.aborted) return
      beat ??= clock.seconds.subscribe(() => {
        dispatch({ type: "tick", at: clock.seconds.get(), checking: latest().checking })
        if (state.get().phase === "idle") stop()
      })
    },
  }
}
