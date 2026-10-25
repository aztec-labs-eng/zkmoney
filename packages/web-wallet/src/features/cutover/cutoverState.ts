/**
 * What the upgrade engine (`MigrationDetectionMount`) publishes for the cutover screens, and what
 * they ask of it. The mount owns the run; the screens only start, cancel and watch it.
 */
import { useSyncExternalStore } from "react"
import type { MetadataMigrationRecord } from "@obsidion/front-core"
import { createExternalState } from "../../lib/externalState"

export interface UpgradeRunError {
  message: string
  /** "UPG-1a2b", for support. */
  reference: string
  at: number
}

export interface UpgradeControls {
  /** Starts, or resumes, the account's upgrade. */
  start: () => void
  /** Ends the run before the hand-off; nothing is sent. */
  cancel: () => void
  record: MetadataMigrationRecord | null
  /** What the run moves, in the token's base units; 0 until quoted. */
  moving: bigint
  /** Every approval and proof is given: the run no longer needs this tab. */
  prepared: boolean
  /** The last start that threw, until the next start. */
  error?: UpgradeRunError
}

const controls = createExternalState<UpgradeControls>({
  start: () => {},
  cancel: () => {},
  record: null,
  moving: 0n,
  prepared: false,
})

export function setUpgradeControls(next: UpgradeControls): void {
  const now = controls.get()
  if (
    now.start === next.start &&
    now.cancel === next.cancel &&
    now.record === next.record &&
    now.moving === next.moving &&
    now.prepared === next.prepared &&
    now.error === next.error
  )
    return
  controls.set(next)
}

export function useUpgradeControls(): UpgradeControls {
  return useSyncExternalStore(controls.subscribe, controls.get)
}

export function upgradeRunError(error: unknown): UpgradeRunError {
  const message = error instanceof Error ? error.message : String(error)
  return {
    message,
    reference: `UPG-${Date.now().toString(16).slice(-4)}`,
    at: Date.now(),
  }
}

/** The cutover screens have taken over the request: the mount keeps its own dialog closed. */
const owned = createExternalState(false)
export const setCutoverOwned = (next: boolean) => owned.set(next)
export const useCutoverOwned = () => useSyncExternalStore(owned.subscribe, owned.get)
