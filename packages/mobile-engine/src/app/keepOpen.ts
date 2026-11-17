import {
  liveStore,
  type OperationRecord,
  type Operations,
  type ReadonlyStore,
} from "@obsidion/front-core"
import type { EngineOperation } from "../protocol"

type Bound = Pick<Operations, "tabBound" | "view">

/** How long the page says the app may close once a transaction is sent, as the web wallet does. */
export const SAFE_SHOWN_MS = 4_000

/**
 * The operation this page proves, as the web wallet's keep-open notice reads it: `keep` while it
 * binds the page (front-core's `tabBound`), then `safe` for {@link SAFE_SHOWN_MS} once its hash is
 * saved. A failed or cancelled one shows nothing, since its request reports it, and one an earlier
 * launch left never binds this page.
 */
export function keepOpen(
  operations: ReadonlyStore<Bound | undefined>,
): ReadonlyStore<EngineOperation | undefined> {
  return liveStore<EngineOperation | undefined>(undefined, {
    whileSubscribed(set) {
      let shown: { id: string; timer?: ReturnType<typeof setTimeout> } | undefined
      const show = (record: OperationRecord, line: EngineOperation["line"]) =>
        set({ id: record.operationId, flow: record.flow, summary: record.summary, line })
      const hide = () => {
        clearTimeout(shown?.timer)
        shown = undefined
        set(undefined)
      }
      const read = ({ tabBound, view }: Bound) => {
        const bound = tabBound.get()
        if (bound) {
          clearTimeout(shown?.timer)
          shown = { id: bound.operationId }
          return show(bound, "keep")
        }
        if (!shown || shown.timer) return
        const record = view.get().records.find((r) => r.operationId === shown?.id)
        if (record?.state !== "sent" && record?.state !== "settled") return hide()
        shown.timer = setTimeout(hide, SAFE_SHOWN_MS)
        show(record, "safe")
      }
      let follows = () => {}
      const follow = () => {
        follows()
        follows = () => {}
        const held = operations.get()
        if (!held) return hide()
        const stops = [held.tabBound, held.view].map((store) => store.subscribe(() => read(held)))
        follows = () => stops.forEach((stop) => stop())
        read(held)
      }
      const stop = operations.subscribe(follow)
      follow()
      return () => {
        stop()
        follows()
        clearTimeout(shown?.timer)
      }
    },
  })
}
