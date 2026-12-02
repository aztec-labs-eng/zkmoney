/**
 * The sheet a requester confirms a payment on that a request link's payer said they made another
 * way. Yes marks the request paid; the chain never sees such a payment, so only the requester can.
 */
import { memoryStore, type ReadonlyStore, type Requests } from "@obsidion/front-core/headless"

export interface ConfirmPaid {
  busy: boolean
  /** The last confirm wasn't saved. */
  failed: boolean
}

export type ConfirmPaidEvent = { type: "busy" } | { type: "failed" }

export function confirmPaidTransition(s: ConfirmPaid, e: ConfirmPaidEvent): ConfirmPaid {
  switch (e.type) {
    case "busy":
      return { busy: true, failed: false }
    case "failed":
      return s.busy ? { busy: false, failed: true } : s
  }
}

export interface ConfirmPaidFlow {
  state: ReadonlyStore<ConfirmPaid>
  start(signal: AbortSignal): void
  /** The payment arrived: the request reads paid, and the sheet closes. */
  confirm(): Promise<void>
}

export function openConfirmPaidFlow(
  deps: { requests: Pick<Requests, "markPaidOutside">; id: string },
  latest: () => { done(): void },
): ConfirmPaidFlow {
  const state = memoryStore<ConfirmPaid>({ busy: false, failed: false })
  const dispatch = (event: ConfirmPaidEvent) => state.set(confirmPaidTransition(state.get(), event))
  let shown: AbortSignal | undefined
  return {
    state: state.readonly,
    start(signal) {
      shown = signal
    },
    async confirm() {
      if (state.get().busy) return
      const signal = shown
      dispatch({ type: "busy" })
      try {
        await deps.requests.markPaidOutside(deps.id)
      } catch {
        if (!signal?.aborted) dispatch({ type: "failed" })
        return
      }
      if (!signal?.aborted) latest().done()
    },
  }
}
