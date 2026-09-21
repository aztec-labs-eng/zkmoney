/**
 * The proving overlay's state, shared the way the notifications panel is: a flow starts a session
 * as the passkey ceremony ends and hands the user back to the app, and the proof reports into it
 * until it settles. Without this the proof runs with no UI attached and the user is told nothing.
 */
import { useSyncExternalStore } from "react"
import type { ProvingStage } from "@obsidion/proving-progress"
import { createExternalState } from "../../lib/externalState"

export type ProvingFlow = "send" | "withdraw"

/**
 * The prover reports milestones, not a fraction, so the bar steps between the four it does report
 * and nothing moves in between. Every position on the bar is a stage the proof actually reached.
 */
const STAGE_PERCENT: Record<ProvingStage, number> = {
  simulating: 15,
  witgen: 40,
  proving: 70,
  mining: 90,
}

export interface ProvingSession {
  flow: ProvingFlow
  percent: number
  /** Offered while the flow can still honour it; a cancel lands at the next stage boundary. */
  onCancel?: () => void
}

const session = createExternalState<ProvingSession | undefined>(undefined)

export function startProvingSession(flow: ProvingFlow, onCancel?: () => void): void {
  session.set({ flow, percent: STAGE_PERCENT.simulating, onCancel })
}

/** Move the bar onto a stage the proof reached. Never backwards: stages can arrive out of order. */
export function advanceProvingSession(stage: string): void {
  const current = session.get()
  const percent = STAGE_PERCENT[stage as ProvingStage]
  if (!current || percent == null || percent <= current.percent) return
  session.set({ ...current, percent })
}

export function endProvingSession(): void {
  session.set(undefined)
}

/** The live session outside React — what the flows and their tests read. */
export function getProvingSession(): ProvingSession | undefined {
  return session.get()
}

export function useProvingSession(): ProvingSession | undefined {
  return useSyncExternalStore(session.subscribe, session.get)
}
