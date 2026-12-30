// The one flow a screen shows at a time, such as the split form's or a split page's: the page opens
// it, copies its state while it stays open, and ends it.
import { WalletError } from "@obsidion/core/errors"
import type { ReadonlyStore } from "@obsidion/front-core/headless"

export interface HostedFlow<S> {
  state: ReadonlyStore<S>
  start(signal: AbortSignal): void
}

export interface FlowHost<S, F extends HostedFlow<S>> {
  /** Ends the open flow, then starts `flow` and shows each of its states while it stays open. */
  open(flow: F, show: (state: S) => void): void
  /** The open flow. With none open, it throws. */
  current(): F
  /** Whether `flow` is still the open one, which a late callback of an ended flow checks. */
  holds(flow: F): boolean
  /** Ends the open flow and calls `cleared`. */
  end(): void
}

/** Hosts one flow at a time; `what` names it in the error when none is open. */
export function flowHost<S, F extends HostedFlow<S>>(
  what: string,
  cleared: () => void,
): FlowHost<S, F> {
  let open: { flow: F; abort: AbortController; stop: () => void } | undefined
  const end = () => {
    open?.abort.abort()
    open?.stop()
    open = undefined
    cleared()
  }
  return {
    open(flow, show) {
      end()
      const abort = new AbortController()
      const copy = () => {
        if (open?.flow === flow) show(flow.state.get())
      }
      open = { flow, abort, stop: flow.state.subscribe(copy) }
      copy()
      flow.start(abort.signal)
    },
    current() {
      if (!open) throw new WalletError("invariant", `no ${what} is open`)
      return open.flow
    },
    holds: (flow) => open?.flow === flow,
    end,
  }
}
