import { useEffect, useState } from "react"
import { PrimaryGradientButton, ProgressBar, Toast } from "@obsidion/web-ds"
import type { FlowPlan, ItemLifecycle, SubmissionMode } from "../../../domain"
import { ITEM_LIFECYCLE } from "../../../domain"
import { useServices } from "../../../services/ServicesContext"
import { ItemLifecycleTrail } from "../../../ui/ItemLifecycleTrail"
import { ExpertRow } from "../../../ui/ExpertRow"

/** Step 4: submit, then follow the item to Confirmed. Every stage is resumable. */
export function StepTrack({
  plan,
  mode,
  initialState,
  onDone,
}: {
  plan: FlowPlan
  mode: SubmissionMode
  initialState: ItemLifecycle
  onDone: () => void
}) {
  const { submission } = useServices()
  const [state, setState] = useState<ItemLifecycle>(initialState)
  const [note, setNote] = useState<string | undefined>()
  const [txRef, setTxRef] = useState<string | null>(null)

  useEffect(() => {
    let alive = true
    let untrack: (() => void) | undefined
    void (async () => {
      const { txRef: ref } = await submission.submit(plan.action, mode)
      if (!alive) return
      setTxRef(ref)
      untrack = submission.track(plan.action, (nextState, nextNote) => {
        setState(nextState)
        if (nextNote) setNote(nextNote)
      })
    })()
    return () => {
      alive = false
      untrack?.()
    }
  }, [submission, plan.action, mode])

  const confirmed = state === "confirmed"
  const fraction = ITEM_LIFECYCLE.indexOf(state) / (ITEM_LIFECYCLE.length - 1)

  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 16 }}>
      <ItemLifecycleTrail current={state} />
      <ProgressBar
        value={fraction}
        tone={confirmed ? "green" : "brand"}
        label={confirmed ? "Done" : "Working on it"}
        sublabel={note}
      />
      {txRef && <ExpertRow label="Submission ref" value={txRef} />}
      {confirmed && (
        <>
          <Toast kind="success" message="Confirmed. This item is fully recovered." />
          <PrimaryGradientButton title="Done" onClick={onDone} />
        </>
      )}
    </div>
  )
}
