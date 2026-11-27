import { memoryStore, type Page } from "@obsidion/front-core/headless"

/** How long the intro covers the form before it opens by itself. */
export const TICKET_INTRO_MS = 2800

/** The golden ticket's intro over its form: covering it, on its way out, or gone. */
export type TicketIntroState = "shown" | "leaving" | "gone"

export type TicketIntroEvent =
  | { type: "open"; reducedMotion: boolean }
  | { type: "ended" }
  | { type: "widened" }

/**
 * Opening leaves through the intro's animation, or at once under reduced motion. The animation's
 * end, or a screen past the art breakpoint, hands the form back.
 */
export function ticketIntroTransition(s: TicketIntroState, e: TicketIntroEvent): TicketIntroState {
  switch (e.type) {
    case "open":
      if (s !== "shown") return s
      return e.reducedMotion ? "gone" : "leaving"
    case "ended":
      return s === "leaving" ? "gone" : s
    case "widened":
      return "gone"
  }
}

export interface TicketIntroInputs {
  /** Whether the reader asks for reduced motion, read when the intro opens. */
  reducedMotion: () => boolean
  /** Hands the form back once the intro is gone. */
  handBack: () => void
}

/**
 * The intro's screen flow. It opens on a tap, or by itself at the Page clock's first second past
 * `TICKET_INTRO_MS` from its start. It hands the form back once.
 */
export function openTicketIntroFlow(
  { clock, shows }: { clock: Pick<Page, "now" | "seconds">; shows: boolean },
  latest: () => TicketIntroInputs,
) {
  const state = memoryStore<TicketIntroState>(shows ? "shown" : "gone")
  const dispatch = (event: TicketIntroEvent) => {
    const before = state.get()
    const next = ticketIntroTransition(before, event)
    if (next === before) return
    state.set(next)
    if (next === "gone") latest().handBack()
  }
  const open = () => dispatch({ type: "open", reducedMotion: latest().reducedMotion() })
  return {
    state: state.readonly,
    start(signal: AbortSignal) {
      if (state.get() !== "shown") return
      const due = clock.now() + TICKET_INTRO_MS
      let wait: (() => void) | undefined = clock.seconds.subscribe(() => {
        if (clock.seconds.get() < due) return
        wait?.()
        wait = undefined
        open()
      })
      signal.addEventListener("abort", () => wait?.(), { once: true })
    },
    open,
    /** The leaving animation ended, or none ran. */
    ended: () => dispatch({ type: "ended" }),
    /** The screen widened past the art breakpoint, where the intro is hidden. */
    widened: () => dispatch({ type: "widened" }),
  }
}
