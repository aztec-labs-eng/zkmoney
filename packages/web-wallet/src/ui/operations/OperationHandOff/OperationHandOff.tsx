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
  leave(): void
  beat: PayWorkingBeat
}

export interface OperationHandOffProps {
  onLeave: () => void
  ref?: Ref<OperationHandOffHandle>
  title?: string
  note?: string
  renderWorking?: (beat: PayWorkingBeat, label?: string, hint?: ReactNode) => ReactNode
  onBeat?: (beat: PayWorkingBeat) => void
  until?: HandOffUntil
  prepared?: boolean
}

export function OperationHandOff({
  onLeave,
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
  const hint = beat === "proving" ? undefined : <LocalPasskeyHint />
  return (
    <>
      {until === "prepared" && prepared && <Opened fire={flow.leave} />}
      {renderWorking ? (
        renderWorking(beat, label, hint)
      ) : (
        <PayWorking beat={beat} title={title} description={label} note={note} hint={hint} />
      )}
    </>
  )
}
