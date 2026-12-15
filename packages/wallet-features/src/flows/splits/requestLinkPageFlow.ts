/**
 * A request link's page flow: a payment its payer says they made another way, confirmed by the
 * requester the way a split's share is.
 */
import { WalletError } from "@obsidion/core/errors"
import { memoryStore, type ReadonlyStore, type Requests } from "@obsidion/front-core/headless"
import type { SplitFailure } from "./splitForm"

export interface RequestLinkPageState {
  confirming: boolean
  busy: boolean
  failed?: SplitFailure
}

export interface RequestLinkPageFlow {
  state: ReadonlyStore<RequestLinkPageState>
  openConfirm(): void
  close(): void
  /** The payment its payer said they made arrived. */
  confirm(): Promise<void>
  start(signal: AbortSignal): void
}

export function openRequestLinkPageFlow(deps: {
  session: { requests: Pick<Requests, "markPaidOutside"> }
  requestId: string
}): RequestLinkPageFlow {
  const state = memoryStore<RequestLinkPageState>({ confirming: false, busy: false })
  const set = (next: Partial<RequestLinkPageState>) => state.set({ ...state.get(), ...next })
  return {
    state: state.readonly,
    openConfirm: () => !state.get().busy && set({ confirming: true, failed: undefined }),
    close: () => !state.get().busy && set({ confirming: false, failed: undefined }),
    async confirm() {
      if (state.get().busy) return
      set({ busy: true, failed: undefined })
      try {
        await deps.session.requests.markPaidOutside(deps.requestId)
        set({ busy: false, confirming: false })
      } catch (e) {
        set({ busy: false, failed: e instanceof WalletError ? { code: e.code, data: e.data } : {} })
      }
    },
    start() {},
  }
}
