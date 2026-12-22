import { toFailure } from "@obsidion/core/errors"
import {
  memoryStore,
  type PaymentRequest,
  type WalletPlatform,
} from "@obsidion/front-core/headless"
import { actionFailed } from "../../failureCode"
import { cancelRequestById } from "./requestActions"
import {
  requestDetailTransition,
  type RequestDetailEvent,
  type RequestDetailState,
} from "./requestDetailTransition"

export interface RequestDetailDeps {
  requestId: string
  initialStep: "detail" | "confirm"
  all(): Promise<readonly PaymentRequest[]>
  cancel(id: string): Promise<boolean>
  platform: Pick<WalletPlatform, "telemetry" | "errors">
}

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
  }
}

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

    async cancel() {
      if (s().busy) return
      dispatch({ type: "cancelling" })
      try {
        if (await deps.cancel(deps.requestId)) {
          if (shown && !shown.aborted) latest().onClose()
          return
        }
        const fresh = await find()
        if (!fresh) latest().onClose()
        dispatch({ type: "lost", row: fresh })
      } catch (cause) {
        actionFailed(telemetry.event, "contact:request-cancel", cause)
        errors.report(cause, "contact:request-cancel")
        dispatch({ type: "failed" })
      }
    },
  }
}

export type RequestDetailFlow = ReturnType<typeof openRequestDetailFlow>
