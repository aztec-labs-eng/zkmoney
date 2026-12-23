import type { EngineFailure } from "@obsidion/mobile-engine/protocol"
import { useEffect, useRef, useState } from "react"
import { NoteLine, Pill, Sheet } from "@obsidion/mobile-ds"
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
  /** The person the request goes to. */
  tag: string
  /** The amount the sheet opens with, as one typed into the search. */
  initialAmount?: string
  /** Called once the request is saved, with the dollars it asks for. */
  onAsked(amount: string): void
  onClose(): void
}

/**
 * Request money from someone, from their chat, Receive's Request money or the search: Send's amount
 * step, with the message the request carries, then Send's wait while the page saves the request. The
 * sheet closes once it is saved, and the request goes to them in the background. One not yet saved
 * when the sheet closes, or another takes its place, stops.
 */
export function AskSheet({ engine, tag, initialAmount = "", onAsked, onClose }: Props) {
  const demo = !!engine.demo
  const [amount, setAmount] = useState(initialAmount)
  const [note, setNote] = useState("")
  const [failure, setFailure] = useState<EngineFailure>()
  /** When the page began to save the request, until it did. */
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
    if (next === "sent") return onAsked(figure)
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
        />
      </Sheet>
    )
  }
  return (
    <Sheet onClose={close}>
      <AmountForm
        title={copy.title}
        subtitle={fill(copy.subtitle, { tag })}
        mark={demo && <Pill label={payCopy.demo.pill} />}
        onClose={close}
        amount={amount}
        onAmount={setAmount}
        message={{
          value: note,
          onChange: setNote,
          label: copy.message,
          placeholder: copy.messagePlaceholder,
        }}
        submit={asked ? fill(copy.submitAmount, { amount: figure }) : copy.submit}
        ready={!!asked}
        onSubmit={() => void ask()}
        footnote={demo ? payCopy.demo.note : undefined}
      >
        {failure && <FailureMessage failure={failure} reports={engine.reports} tag={tag} />}
        {!demo && <NoteLine icon="info" label={fill(copy.note, { tag })} />}
      </AmountForm>
    </Sheet>
  )
}
