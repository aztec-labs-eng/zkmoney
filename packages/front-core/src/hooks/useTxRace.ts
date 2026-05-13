/**
 * `useTxRace` — React hook surfacing a Cancel / Speed Up race lifecycle for
 * a single original tx hash. Reads the singleton `TxLifecycleService` and
 * subscribes to its event stream.
 *
 * Returned shape:
 *   - `record`            — current `TxRaceRecord` (or null if no race exists).
 *   - `terminalState`     — the terminal classification once resolved.
 *   - `transitionalSignal`— most recent transitional signal (cleared on terminal).
 *   - `isStillPending`    — true once the race has passed its 90s deadline
 *                           without terminalizing (per plan line 1091).
 */

import { useEffect, useState } from "react"
import type { TxRaceErrorReason, TxRaceTerminalState, TxRaceTransitionalSignal } from "@obsidion/sdk"

import {
  TxLifecycleService,
  type TxLifecycleEvent,
  type TxRaceRecord,
} from "../core/services/transactions"

export interface UseTxRaceResult {
  record: TxRaceRecord | null
  terminalState: TxRaceTerminalState | undefined
  errorReason: TxRaceErrorReason | undefined
  transitionalSignal: TxRaceTransitionalSignal | undefined
  isStillPending: boolean
}

const RACE_DEADLINE_MS = 90_000

export function useTxRace(originalTxHash: string | undefined): UseTxRaceResult {
  const [record, setRecord] = useState<TxRaceRecord | null>(null)
  const [transitionalSignal, setTransitional] = useState<
    TxRaceTransitionalSignal | undefined
  >(undefined)
  const [isStillPending, setIsStillPending] = useState(false)

  useEffect(() => {
    if (!originalTxHash) {
      setRecord(null)
      setTransitional(undefined)
      setIsStillPending(false)
      return
    }

    const service = TxLifecycleService.getInstance()

    // Initial read.
    const initial = service.getRace(originalTxHash)
    setRecord(initial)
    if (initial) {
      const past = Date.now() - initial.submittedAt > RACE_DEADLINE_MS
      setIsStillPending(past && initial.terminalState === undefined)
    }

    const unsubscribe = service.subscribe((event: TxLifecycleEvent) => {
      if (
        event.type === "race-terminal" &&
        event.originalTxHash.toLowerCase() === originalTxHash.toLowerCase()
      ) {
        setRecord(event.record)
        setTransitional(undefined)
        setIsStillPending(false)
        return
      }
      if (
        event.type === "race-status-change" &&
        event.originalTxHash.toLowerCase() === originalTxHash.toLowerCase()
      ) {
        setRecord(event.record)
        return
      }
      if (
        event.type === "race-transitional" &&
        event.originalTxHash.toLowerCase() === originalTxHash.toLowerCase()
      ) {
        setTransitional(event.signal)
        // Re-read the record so the consumer sees deadline-elapsed updates.
        const fresh = service.getRace(originalTxHash)
        if (fresh) {
          setRecord(fresh)
          const past = Date.now() - fresh.submittedAt > RACE_DEADLINE_MS
          setIsStillPending(past && fresh.terminalState === undefined)
        }
      }
    })

    return () => {
      unsubscribe()
    }
  }, [originalTxHash])

  return {
    record,
    terminalState: record?.terminalState,
    errorReason: record?.errorReason,
    transitionalSignal,
    isStillPending,
  }
}
