import { memoryStore, type TransakRampClient } from "@obsidion/front-core"
import { parseTransakOrderEvent, type TransakOrder } from "../transak"

export interface TransakFlowState {
  widgetUrl?: string
  failed?: "session" | "incomplete"
  order?: TransakOrder
}

export type TransakFlowEvent =
  | { type: "session"; widgetUrl: string }
  | { type: "sessionFailed" }
  | { type: "widget"; parsed: TransakOrder | "incomplete" }

/** The first complete order wins: later widget messages change nothing. */
export function transakTransition(s: TransakFlowState, e: TransakFlowEvent): TransakFlowState {
  if (e.type === "session") return { ...s, widgetUrl: e.widgetUrl }
  if (e.type === "sessionFailed") return { ...s, failed: "session" }
  if (s.order) return s
  if (e.parsed === "incomplete") return { ...s, failed: "incomplete" }
  return { ...s, failed: undefined, order: e.parsed }
}

/** Opens a widget session and takes the sell order the widget posts. */
export function openTransakFlow(
  ramp: TransakRampClient | undefined,
  events: Pick<Window, "addEventListener"> = window,
) {
  const state = memoryStore<TransakFlowState>({})
  const dispatch = (event: TransakFlowEvent) => state.set(transakTransition(state.get(), event))
  return {
    state: state.readonly,
    start(signal: AbortSignal) {
      ramp?.openSession().then(
        (widgetUrl) => !signal.aborted && dispatch({ type: "session", widgetUrl }),
        (e: unknown) => {
          console.warn("[transak] session failed:", e)
          if (!signal.aborted) dispatch({ type: "sessionFailed" })
        },
      )
      const onMessage = (e: MessageEvent) => {
        const parsed = parseTransakOrderEvent(e.origin, e.data)
        if (parsed) dispatch({ type: "widget", parsed })
      }
      events.addEventListener("message", onMessage, { signal })
    },
  }
}
