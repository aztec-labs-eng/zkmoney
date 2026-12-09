/**
 * The "Check again" pill's beat. A press spins until at least CHECK_SPIN_MS has passed and the read
 * is back, so a read that answers at once still shows it ran, then says it checked for CHECKED_MS.
 * Both run on the page's clock, so each ends on the first tick after it.
 */
import { memoryStore, type Page } from "@obsidion/front-core/headless"

/** The least a press spins for, so a read that answers at once still shows it ran. */
const CHECK_SPIN_MS = 700
const CHECKED_MS = 1500

/** Each phase but idle holds the page time before which it stays. */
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

/** What the flow reads from the latest render. */
export interface CheckAgainInputs {
  /** A read is out. */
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
    /** Starts the spin; the caller starts the read. */
    press() {
      dispatch({ type: "pressed", at: clock.now() })
      // The screen going drops the beat.
      if (!shown || shown.aborted) return
      beat ??= clock.seconds.subscribe(() => {
        dispatch({ type: "tick", at: clock.seconds.get(), checking: latest().checking })
        if (state.get().phase === "idle") stop()
      })
    },
  }
}
