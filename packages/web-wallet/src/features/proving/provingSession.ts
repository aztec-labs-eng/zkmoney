/**
 * The proving overlay's state, shared the way the notifications panel is: a flow starts a session
 * as the passkey ceremony ends and hands the user back to the app, and the proof reports into it
 * until it settles. Without this the proof runs with no UI attached and the user is told nothing.
 */
import { useSyncExternalStore } from "react"
import { provingProgress } from "@obsidion/proving-progress"
import { createExternalState } from "../../lib/externalState"

export type ProvingFlow = "send" | "withdraw"

/**
 * Milestones the bar can sit on, from both sources that report one: the flow's own stages
 * (`building`/`resolving` → `proving` → `submitting`) and the prover's `stage-start` events.
 * The two vocabularies overlap only on `proving`, which means the same thing in each.
 *
 * On web the prover reports `mining` alone — `witgen` comes from the mobile JSI prover — so the
 * flow stages carry most of this bar. Nothing moves between milestones: every position it shows
 * is one the flow or the prover actually reached.
 */
const STAGE_PERCENT: Record<string, number> = {
  resolving: 15,
  building: 15,
  simulating: 25,
  witgen: 35,
  proving: 45,
  submitting: 75,
  mining: 90,
}

export interface ProvingSession {
  flow: ProvingFlow
  percent: number
  /** Offered while the flow can still honour it; a cancel lands at the next stage boundary. */
  onCancel?: () => void
}

const session = createExternalState<ProvingSession | undefined>(undefined)

/** Live only while a session is, so a stray prover event cannot raise the sheet on its own. */
let unsubscribe: (() => void) | undefined

export function startProvingSession(flow: ProvingFlow, onCancel?: () => void): void {
  session.set({ flow, percent: STAGE_PERCENT.proving, onCancel })
  if (unsubscribe) return
  const onStage = (ev: { stage: string }) => advanceProvingSession(ev.stage)
  provingProgress.on("stage-start", onStage)
  unsubscribe = () => provingProgress.off("stage-start", onStage)
}

/** Move the bar onto a stage that was reached. Never backwards: stages can arrive out of order. */
export function advanceProvingSession(stage: string): void {
  const current = session.get()
  const percent = STAGE_PERCENT[stage]
  if (!current || percent == null || percent <= current.percent) return
  session.set({ ...current, percent })
}

export function endProvingSession(): void {
  unsubscribe?.()
  unsubscribe = undefined
  session.set(undefined)
}

/** The live session outside React — what the flows and their tests read. */
export function getProvingSession(): ProvingSession | undefined {
  return session.get()
}

export function useProvingSession(): ProvingSession | undefined {
  return useSyncExternalStore(session.subscribe, session.get)
}
