import type { EngineFailure } from "@obsidion/mobile-engine/protocol"
import { useEffect, useRef, useState } from "react"
import { Pill, Sheet } from "@obsidion/mobile-ds"
import type { EngineClient } from "../../logic/engineClient/engineClient"
import { fill } from "../../logic/fill/fill"
import { afterAsk, contactRequest, shownAmount } from "../../logic/pay/pay"
import { AmountForm } from "../AmountForm/AmountForm"
import { FailureMessage } from "../FailureMessage/FailureMessage"
import { Wait } from "../PaySheet/PaySheet"
import { copy as payCopy } from "../PaySheet/PaySheet.copy"
import { copy } from "./AskSheet.copy"

interface Props {
  engine: EngineClient
  /** The contact the request asks. */
  tag: string
  /** The amount the sheet opens with, as one typed into the search. */
  initialAmount?: string
  /** Called once the contact has the request, and when the person closes the sheet. */
  onClose(): void
}

/**
 * Request, from a contact's page: Send's amount step, with the message the request carries, then
 * Send's wait while the request goes to them over XMTP. The sheet closes once they have it, and the
 * chat shows it. A request still on its way when the sheet closes, or another takes its place, stops.
 */
export function AskSheet({ engine, tag, initialAmount = "", onClose }: Props) {
  const demo = !!engine.demo
  const [amount, setAmount] = useState(initialAmount)
  const [note, setNote] = useState("")
  const [failure, setFailure] = useState<EngineFailure>()
  /** When the request went, while it is on its way. */
  const [since, setSince] = useState<number>()
  const sending = useRef(false)
  /** The sheet closed, or another took its place: a reply that comes after changes nothing. */
  const gone = useRef(false)
  useEffect(() => {
    gone.current = false
    return () => {
      gone.current = true
      if (sending.current) void engine.request("abandonContactRequest", null)
    }
  }, [engine])
  // iOS keeps a closed sheet up while it slides away, so the request stops at the close itself.
  const close = () => {
    gone.current = true
    if (sending.current) void engine.request("abandonContactRequest", null)
    sending.current = false
    onClose()
  }
  const asked = contactRequest({ amount, note }, tag)
  const figure = shownAmount(amount)

  const ask = async () => {
    if (!asked || sending.current) return
    sending.current = true
    setFailure(undefined)
    setSince(Date.now())
    const reply = await engine.request("requestFromContact", asked)
    sending.current = false
    if (gone.current) return
    const next = afterAsk(reply)
    if (next === "sent") return onClose()
    setSince(undefined)
    setFailure(next.failure)
  }

  if (since !== undefined) {
    return (
      <Sheet onClose={close}>
        <Wait
          beat="requesting"
          since={since}
          what={fill(copy.requesting, { amount: figure, tag })}
          paused={false}
          demo={demo}
          onClose={close}
        />
      </Sheet>
    )
  }
  return (
    <Sheet onClose={close}>
      <AmountForm
        title={fill(copy.title, { tag })}
        subtitle={fill(payCopy.tag.subtitle, { tag })}
        mark={demo && <Pill label={payCopy.demo.pill} />}
        onClose={close}
        amount={amount}
        onAmount={setAmount}
        message={{ value: note, onChange: setNote }}
        submit={asked ? fill(copy.submitAmount, { amount: figure }) : copy.submit}
        ready={!!asked}
        onSubmit={() => void ask()}
        footnote={demo ? payCopy.demo.note : undefined}
      >
        {failure && <FailureMessage failure={failure} reports={engine.reports} />}
      </AmountForm>
    </Sheet>
  )
}
