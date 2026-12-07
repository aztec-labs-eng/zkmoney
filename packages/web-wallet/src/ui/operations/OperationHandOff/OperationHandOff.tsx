/**
 * A flow's working phase, drawn: the working beat until the hand-off flow leaves and the bell
 * carries the operation. The flow decides when (`openHandOffFlow`).
 */
import { useImperativeHandle, type ReactNode, type Ref } from "react"
import { useStore } from "@obsidion/front-core/react"
import {
  openHandOffFlow,
  type HandOffUntil,
} from "@obsidion/wallet-features/flows/operations/handOffFlow"
import { flowCopy } from "@obsidion/wallet-features/operations/operationCopy"
import copy from "@obsidion/wallet-features/operations/OperationHandOff.copy"
import { PayWorking, type PayWorkingBeat } from "../../contacts/PayWorking"
import { LocalPasskeyHint } from "../../identity/LocalPasskeyHint/LocalPasskeyHint"
import { Opened, useScreenFlow } from "../../parts/useScreenFlow"
import { useSession } from "../../../session/session"

export interface OperationHandOffHandle {
  /** Leave now, as the hand-off would: the bell carries the operation, which runs on. */
  leave(): void
  /** `signing` while a passkey prompt is up; `proving` once the flow's ceremonies are over. */
  beat: PayWorkingBeat
}

export interface OperationHandOffProps {
  /** Leave the flow's surface. Called at most once. */
  onLeave: () => void
  /** For a surface whose own close leaves the same way. */
  ref?: Ref<OperationHandOffHandle>
  /** Offered on the working beat while the flow can still honour it. */
  onCancel?: () => void
  /** What the flow does, in place of the beat's words. */
  title?: string
  /** A banner under it until the passkey prompt is over. */
  note?: string
  /**
   * The working beat, for a flow that draws its own; `PayWorking` otherwise. `label` names a child
   * operation the root runs, in place of the preparing text. `hint` is the passkey advice to place
   * under the stage; absent once the prompt is over.
   */
  renderWorking?: (beat: PayWorkingBeat, label?: string, hint?: ReactNode) => ReactNode
  /** Each beat the hand-off moves to, for a flow that draws its status elsewhere. */
  onBeat?: (beat: PayWorkingBeat) => void
  until?: HandOffUntil
  /** With `until="prepared"`, the flow is prepared: the hand-off leaves. */
  prepared?: boolean
}

export function OperationHandOff({
  onLeave,
  onCancel,
  title,
  note,
  renderWorking,
  onBeat,
  until = "handoff",
  prepared = false,
  ref,
}: OperationHandOffProps) {
  const session = useSession()
  const { operations, page } = session
  const flow = useScreenFlow({ session, onLeave, onBeat, until }, openHandOffFlow)
  const { beat, root } = useStore(flow.state)
  useImperativeHandle(ref, () => ({ leave: flow.leave, beat }), [flow, beat])
  const lastSendWait = useStore(page.prover.progress, (p) => p.waitingForLastSend)
  const live = useStore(operations.live)
  const child = useStore(operations.view, ({ records }) =>
    root ? records.find((r) => r.parent === root && live.has(r.operationId)) : undefined,
  )
  const label = lastSendWait
    ? copy.waitingForLastPayment
    : child
    ? flowCopy(child.flow).live
    : undefined
  // Up from the first beat: the browser's sheet is modal, so the line should be up before it.
  const hint = beat === "proving" ? undefined : <LocalPasskeyHint />
  return (
    <>
      {until === "prepared" && prepared && <Opened fire={flow.leave} />}
      {renderWorking ? (
        renderWorking(beat, label, hint)
      ) : (
        <PayWorking
          beat={beat}
          label={label}
          title={title}
          note={beat === "proving" ? undefined : note}
          onCancel={onCancel}
          hint={hint}
        />
      )}
    </>
  )
}
