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
  /** Called once the contact has the request, and when the person closes the sheet. */
  onClose(): void
}

/**
 * Request, from a contact's page: Send's amount step, with the message the request carries, then
 * Send's wait while the request goes to them over XMTP. The sheet closes once they have it, and the
 * chat shows it. A request still on its way when the sheet goes stops.
 */
export function AskSheet({ engine, tag, onClose }: Props) {
  const demo = !!engine.demo
  const [amount, setAmount] = useState("")
  const [note, setNote] = useState("")
  const [failure, setFailure] = useState<EngineFailure>()
  /** When the request went, while it is on its way. */
  const [since, setSince] = useState<number>()
  const mounted = useRef(false)
  const sending = useRef(false)
  useEffect(() => {
    mounted.current = true
    return () => {
      mounted.current = false
      if (sending.current) void engine.request("abandonContactRequest", null)
    }
  }, [engine])
  const asked = contactRequest({ amount, note }, tag)
  const figure = shownAmount(amount)

  const ask = async () => {
    if (!asked || sending.current) return
    sending.current = true
    setFailure(undefined)
    setSince(Date.now())
    const reply = await engine.request("requestFromContact", asked)
    sending.current = false
    if (!mounted.current) return
    const next = afterAsk(reply)
    if (next === "sent") return onClose()
    setSince(undefined)
    setFailure(next.failure)
  }

  if (since !== undefined) {
    return (
      <Sheet onClose={onClose}>
        <Wait
          beat="requesting"
          since={since}
          what={fill(copy.requesting, { amount: figure, tag })}
          paused={false}
          demo={demo}
          onClose={onClose}
        />
      </Sheet>
    )
  }
  return (
    <Sheet onClose={onClose}>
      <AmountForm
        title={fill(copy.title, { tag })}
        subtitle={fill(payCopy.tag.subtitle, { tag })}
        mark={demo && <Pill label={payCopy.demo.pill} />}
        onClose={onClose}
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
