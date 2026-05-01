import { useEffect, useState } from "react"
import {
  provingProgress,
  ProvingStage,
  type ProvingProgressEvent,
  type StageSnapshot,
} from "@obsidion/proving-progress"

/**
 * U2: read live + persisted stage state for an op id so the activity detail
 * sheet's four-row stage feed (sim → witgen → prove → mine) survives
 * dismiss/re-mount mid-prove.
 *
 * On mount, reads `provingProgress.getCurrentStageSnapshot(operationId)` so a
 * sheet opened mid-prove rebuilds the same state the prior mount saw. Then
 * subscribes to `stage-start` / `stage-complete` events filtered by
 * `operationId`. Events for other in-flight ops are ignored.
 *
 * Returns `null`-stage initial state when:
 *   - `operationId` is undefined (legacy row pre-dating async-send), OR
 *   - No snapshot exists yet (event hasn't fired yet, or the snapshot was
 *     TTL-evicted post-terminal). Callers fall back to the synth row's
 *     persisted `detailedStatus` in that case to render `done`-everywhere
 *     for terminal rows.
 *
 * The hook does NOT touch `PendingTxStore` / `TxRaceStorage` (which throw if
 * singletons aren't bootstrapped — round-5 MUST-FIX 2). It only reads from
 * the proving-progress singleton, which is bootstrapped unconditionally.
 */
export function useTxStageFeed(operationId: string | undefined): StageSnapshot {
  const [snapshot, setSnapshot] = useState<StageSnapshot>(() =>
    operationId !== undefined
      ? provingProgress.getCurrentStageSnapshot(operationId) ?? emptySnapshot()
      : emptySnapshot(),
  )

  useEffect(() => {
    if (operationId === undefined) {
      setSnapshot(emptySnapshot())
      return
    }

    // Re-read on op-id change so a row swap inside the same sheet picks up
    // the new op id's snapshot synchronously.
    setSnapshot(provingProgress.getCurrentStageSnapshot(operationId) ?? emptySnapshot())

    const onStart = (e: ProvingProgressEvent) => {
      if (e.operationId !== operationId) return
      setSnapshot((prev) => ({ ...prev, stage: e.stage }))
    }
    const onComplete = (e: { stage: ProvingStage; operationId?: string }) => {
      if (e.operationId !== operationId) return
      setSnapshot((prev) => ({
        ...prev,
        completed: { ...prev.completed, [e.stage]: true },
      }))
    }

    provingProgress.on("stage-start", onStart)
    provingProgress.on("stage-complete", onComplete)
    return () => {
      provingProgress.off("stage-start", onStart)
      provingProgress.off("stage-complete", onComplete)
    }
  }, [operationId])

  return snapshot
}

function emptySnapshot(): StageSnapshot {
  return {
    stage: null,
    completed: {
      [ProvingStage.Simulating]: false,
      [ProvingStage.Witgen]: false,
      [ProvingStage.Proving]: false,
      [ProvingStage.Mining]: false,
    },
  }
}
