import type { EngineFailure } from "@obsidion/mobile-engine/protocol"
import requestCopy from "@obsidion/wallet-features/contacts/RequestDetailModal/RequestDetailModal.copy"
import { useState } from "react"
import { useConfirm } from "../../hooks/useConfirm"
import type { EngineClient } from "../../logic/engineClient/engineClient"
import { copy } from "../RequestSheet/RequestSheet.copy"
import { copy as txCopy } from "../TxDetailSheet/TxDetailSheet.copy"

/** Why the last answer changed nothing: the page's failure when it gave one, and what to say. */
interface Problem {
  words: string
  failure?: EngineFailure
}

export type Answers = ReturnType<typeof useAnswers>

/** What the rows of Requests answer a request with, one at a time, as its sheet does. */
export function useAnswers(engine: EngineClient) {
  const [busy, setBusy] = useState(false)
  const [problem, setProblem] = useState<Problem>()
  const confirm = useConfirm()

  const answer = async (
    method: "declineRequest" | "cancelRequest" | "remindRequest",
    id: string,
    words: string,
  ) => {
    if (busy) return
    setBusy(true)
    setProblem(undefined)
    const reply = await engine.request(method, { id })
    setBusy(false)
    if (!reply.ok) setProblem({ words, failure: reply.failure })
    else if (!reply.value) setProblem({ words })
  }

  return {
    busy,
    problem,
    decline: (id: string) => void answer("declineRequest", id, copy.errors.declineFailed),
    remind: (id: string) => void answer("remindRequest", id, copy.errors.remindFailed),
    cancel: (id: string) =>
      confirm(
        {
          title: txCopy.cancelRequest.title,
          keep: copy.cancelConfirm.keep,
          act: requestCopy.cancel.action,
        },
        () => void answer("cancelRequest", id, copy.errors.cancelFailed),
      ),
    cancelLink: (id: string) =>
      confirm(
        {
          title: txCopy.cancelRequest.title,
          body: txCopy.cancelRequest.warning,
          keep: txCopy.cancelRequest.keep,
          act: txCopy.cancelRequest.cancel,
        },
        () => void answer("cancelRequest", id, txCopy.cancelRequest.gone),
      ),
  }
}
