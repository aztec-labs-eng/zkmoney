/**
 * The request detail sheet's flow: it loads the request's row once per open, and runs the cancel
 * chain (confirm, local flip, "Request cancelled", then close).
 */
import { toFailure } from "@obsidion/core/errors"
import {
  memoryStore,
  type Page,
  type PaymentRequest,
  type WalletPlatform,
} from "@obsidion/front-core/headless"
import { failureCode } from "../../failureCode"
import { cancelRequestById } from "./requestActions"
import {
  requestDetailTransition,
  type RequestDetailEvent,
  type RequestDetailState,
} from "./requestDetailTransition"

/** The "Request cancelled" beat, before the sheet closes. */
const CANCELLED_BEAT_MS = 1600

export interface RequestDetailDeps {
  requestId: string
  initialStep: "detail" | "confirm"
  /** The saved requests, once loaded. */
  all(): Promise<readonly PaymentRequest[]>
  /** Flips the request to cancelled: false when it had already ended. */
  cancel(id: string): Promise<boolean>
  /** Where a failed cancel's event and report go. */
  platform: Pick<WalletPlatform, "telemetry" | "errors">
  /** The page's clock, which the cancelled beat waits on. */
  clock: Pick<Page, "now" | "seconds">
}

/** The flow's services from the session it runs in. */
export function requestDetailFlowDeps(
  session: Parameters<typeof cancelRequestById>[0],
  requestId: string,
  initialStep: RequestDetailDeps["initialStep"],
): RequestDetailDeps {
  return {
    requestId,
    initialStep,
    all: () => session.requests.all(),
    cancel: (id) => cancelRequestById(session, id),
    platform: session.page.platform,
    clock: session.page,
  }
}

/** What the flow reads from the latest render. */
export interface RequestDetailInputs {
  onClose: () => void
}

export function openRequestDetailFlow(deps: RequestDetailDeps, latest: () => RequestDetailInputs) {
  const { telemetry, errors } = deps.platform
  const state = memoryStore<RequestDetailState>({ step: deps.initialStep, busy: false })
  const s = () => state.get()
  const dispatch = (event: RequestDetailEvent) => state.set(requestDetailTransition(s(), event))
  const find = async () => (await deps.all()).find((r) => r.id === deps.requestId)
  let shown: AbortSignal | undefined

  return {
    state: state.readonly,
    /**
     * Loads once per open: the sheet owns the row for its lifetime, and closes when it's gone. A
     * failed read leaves its code, which the sheet shows.
     */
    start(signal: AbortSignal) {
      shown = signal
      void find().then(
        (row) => {
          if (signal.aborted) return
          if (row) dispatch({ type: "loaded", row })
          else latest().onClose()
        },
        (e: unknown) => {
          if (!signal.aborted) dispatch({ type: "unread", code: toFailure(e).code })
        },
      )
    },

    confirm() {
      dispatch({ type: "confirm" })
    },

    /** Cancelling only flips the local row: the peer's copy stays. */
    async cancel() {
      if (s().busy) return
      dispatch({ type: "cancelling" })
      try {
        if (await deps.cancel(deps.requestId)) {
          dispatch({ type: "cancelled" })
          // The sheet going drops the beat.
          if (!shown || shown.aborted) return
          const { clock } = deps
          const due = clock.now() + CANCELLED_BEAT_MS
          let beat: (() => void) | undefined = clock.seconds.subscribe(() => {
            if (clock.seconds.get() < due) return
            beat?.()
            beat = undefined
            latest().onClose()
          })
          shown.addEventListener("abort", () => beat?.(), { once: true })
          return
        }
        // Lost the race to a terminal status: show what the row became.
        const fresh = await find()
        if (!fresh) latest().onClose()
        dispatch({ type: "lost", row: fresh })
      } catch (cause) {
        telemetry.event("action_failed", {
          action: "contact:request-cancel",
          code: failureCode(cause),
        })
        errors.report(cause, "contact:request-cancel")
        dispatch({ type: "failed" })
      }
    },
  }
}

export type RequestDetailFlow = ReturnType<typeof openRequestDetailFlow>
