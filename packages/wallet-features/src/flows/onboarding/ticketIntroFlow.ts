import { clockPasses, memoryStore, type Page } from "@obsidion/front-core/headless"

export const TICKET_INTRO_MS = 2800

export type TicketIntroState = "shown" | "leaving" | "gone"

export type TicketIntroEvent =
  | { type: "open"; reducedMotion: boolean }
  | { type: "ended" }
  | { type: "widened" }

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
  reducedMotion: () => boolean
  handBack: () => void
}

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
      void clockPasses(clock.seconds, clock.now() + TICKET_INTRO_MS, signal).then(
        (passed) => passed && open(),
      )
    },
    open,
    ended: () => dispatch({ type: "ended" }),
    widened: () => dispatch({ type: "widened" }),
  }
}
