/**
 * Cancelling a transaction by its operation id from anywhere in the app: a request store, the one
 * confirm host that answers it, and a hook that follows an operation's cancel state.
 */
import { useEffect, useState, useSyncExternalStore } from "react"
import { PrimaryGradientButton } from "@obsidion/web-ds"
import {
  cancelOperation,
  operationStatus,
  subscribeOperationStatus,
  type OperationStatus,
} from "@obsidion/sdk"
import { createExternalState } from "../lib/externalState"
import { ConfirmCancelModal } from "../ui/ConfirmCancelModal"
import { Modal } from "../ui/Modal"

export type CancelNoun = "send" | "paylink" | "claim" | "withdrawal" | "reclaim"

const DISCARDED = "The proof that's running will finish, then it's thrown away."

const COPY: Record<CancelNoun, { title: string; body: string; confirm: string }> = {
  send: {
    title: "Cancel this send?",
    body: `${DISCARDED} Nothing is sent.`,
    confirm: "Cancel send",
  },
  paylink: {
    title: "Cancel this paylink?",
    body: `${DISCARDED} Nothing is sent, and the link won't work.`,
    confirm: "Cancel paylink",
  },
  claim: {
    title: "Cancel this claim?",
    body: `${DISCARDED} The link stays claimable.`,
    confirm: "Cancel claim",
  },
  withdrawal: {
    title: "Cancel this withdrawal?",
    body: `${DISCARDED} Nothing leaves your balance.`,
    confirm: "Cancel withdrawal",
  },
  reclaim: {
    title: "Stop this?",
    body: `${DISCARDED} The link stays as it is.`,
    confirm: "Stop",
  },
}

/**
 * A cancel that arrived too late. For a link the generic wording would read as "this link is beyond
 * help" moments before the escrow refund becomes available on the same button.
 */
const TOO_LATE: Partial<Record<CancelNoun, string>> = {
  paylink: "This link is on its way. Once it's confirmed, you can cancel it if nobody has claimed it.",
}
const TOO_LATE_DEFAULT = "It can't be cancelled now."

export interface OperationCancelRequest {
  operationId: string
  noun: CancelNoun
  /** Where focus goes when the confirm closes and its opener is gone. */
  returnFocus?: () => HTMLElement | null | undefined
  /** Runs only once the cancel is actually accepted, never when the confirm is dismissed. */
  onAccepted?: () => void
}

const pending = createExternalState<OperationCancelRequest | null>(null)

/** Asks the user to confirm cancelling `operationId`. */
export function requestOperationCancel(request: OperationCancelRequest): void {
  pending.set(request)
}

/** The live cancel state of `operationId`; unknown when there is none. */
export function useOperationStatus(operationId: string | undefined): OperationStatus {
  return useSyncExternalStore(subscribeOperationStatus, () => operationStatus(operationId ?? ""))
}

/** A working sheet's Cancel for `operationId`: no confirm, and offered until the tx is being sent. */
export function useSheetCancel(operationId: string | undefined): {
  onCancel?: () => void
  cancelling: boolean
} {
  const status = useOperationStatus(operationId)
  const live = status.phase === "pending" || status.phase === "running"
  if (!operationId || !live) return { cancelling: false }
  if (status.cancelled) return { cancelling: true }
  return { onCancel: () => void cancelOperation(operationId), cancelling: false }
}

/** Mounted once inside the shell; renders the confirm for the latest request. */
export function OperationCancelHost() {
  const request = useSyncExternalStore(pending.subscribe, pending.get)
  const status = useOperationStatus(request?.operationId)
  const [tooLate, setTooLate] = useState<OperationCancelRequest | null>(null)
  // A tx that starts sending while the confirm is open can no longer be cancelled; say so and keep
  // saying so after it ends.
  const sending = !!request && status.phase === "sending"
  useEffect(() => {
    if (sending) setTooLate(request)
  }, [sending, request])
  if (!request) return null

  const close = () => {
    const fallback = request.returnFocus?.()
    setTooLate(null)
    pending.set(null)
    if (!fallback) return
    setTimeout(() => {
      const active = document.activeElement
      if (!active || active === document.body) fallback.focus()
    })
  }

  if (tooLate === request || sending) {
    return (
      <Modal variant="create" label="Already being sent" onClose={close}>
        <div className="ww-create-modal__body">
          <div className="ww-cancel-confirm">
            <span className="ww-cancel-confirm__title">Already being sent</span>
            <span className="ww-cancel-confirm__sub">
              {TOO_LATE[request.noun] ?? TOO_LATE_DEFAULT}
            </span>
          </div>
          <PrimaryGradientButton title="OK" onClick={close} />
        </div>
      </Modal>
    )
  }

  const copy = COPY[request.noun]
  return (
    <ConfirmCancelModal
      title={copy.title}
      body={copy.body}
      confirmLabel={copy.confirm}
      onConfirm={() => {
        if (cancelOperation(request.operationId) === "too-late") {
          setTooLate(request)
          return
        }
        close()
        request.onAccepted?.()
      }}
      onClose={close}
    />
  )
}
