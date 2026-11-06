import { memoryStore, type ReadonlyStore } from "@obsidion/front-core"
import type { RingPhase } from "./RingLoader"

/** The ring takes a new phase halfway through the old block's fade-out. */
const RING_LAG_MS = 150
/** The new block fades in 100ms after the old one's 300ms fade-out ends. */
const IN_AT_MS = 400
/** The arc's closing sweep, which the arrived block waits for. */
const ARC_CLOSE_MS = 900

export interface RingScheduleState {
  /** The phase the ring shows. */
  ring: RingPhase
  /** The phase the ring takes once its motion lands. */
  next?: RingPhase
  /** The block faded in for change number `change`, or null while it waits. */
  block: string | null
  change: number
}

export interface RingSchedule {
  state: ReadonlyStore<RingScheduleState>
  /** Takes the stage's latest phase and block, and returns the block's change number. */
  change(ring: RingPhase, block: string, options: { reducedMotion: boolean }): number
  /** The ring's motion landed on `phase`. */
  settled(phase: RingPhase): void
  /** Arms the pending switches, and returns the stop that clears them. */
  start(): () => void
}

/**
 * When the stage's ring and block switch. The ring lags a change, and leaving bridging or arriving
 * it waits for its motion to land. A block fades in 400ms after its change; arrived also waits for
 * the ring to show it and its arc to close. A newer change skips the ones before it. `change` never
 * notifies, so a render may call it.
 */
export function createRingSchedule(ring: RingPhase, block: string): RingSchedule {
  const now = () => performance.now()
  let input = { ring, block }
  let lagged = ring
  let shown = ring
  let next: RingPhase | undefined
  let changes = 0
  let changedAt = now()
  let blockIn = true
  let settledAt = { ring, at: changedAt }
  let lagTimer: ReturnType<typeof setTimeout> | undefined
  let blockTimer: ReturnType<typeof setTimeout> | undefined
  const state = memoryStore<RingScheduleState>({ ring, block, change: 0 })

  const publish = () =>
    state.set({ ring: shown, next, block: blockIn ? input.block : null, change: changes })

  const show = (phase: RingPhase) => {
    shown = phase
    next = undefined
    settledAt = { ring: phase, at: now() }
    scheduleBlock()
  }

  /** Leaving bridging waits for the flip; leaving arriving, but not for bridging, the breathe. */
  const advance = () => {
    if (shown === lagged) next = undefined
    else if (shown === "bridging" || (shown === "arriving" && lagged !== "bridging")) next = lagged
    else show(lagged)
  }

  const scheduleBlock = () => {
    clearTimeout(blockTimer)
    // Only arrived waits for the ring, then for its arc to close.
    const waits = input.ring === "arrived"
    if (blockIn || (waits && settledAt.ring !== input.ring)) return
    const due = Math.max(changedAt + IN_AT_MS, waits ? settledAt.at + ARC_CLOSE_MS : 0)
    blockTimer = setTimeout(() => {
      blockIn = true
      publish()
    }, Math.max(0, due - now()))
  }

  const lag = () => {
    clearTimeout(lagTimer)
    if (input.ring === lagged) return
    lagTimer = setTimeout(() => {
      lagged = input.ring
      advance()
      publish()
    }, RING_LAG_MS)
  }

  const stop = () => {
    clearTimeout(lagTimer)
    clearTimeout(blockTimer)
  }

  return {
    state: state.readonly,
    change(ring, block, { reducedMotion }) {
      if (ring === input.ring && block === input.block) return changes
      const ringChanged = ring !== input.ring
      if (block !== input.block) {
        changes++
        changedAt = now()
        blockIn = false
      }
      input = { ring, block }
      if (reducedMotion) {
        stop()
        lagged = ring
        blockIn = true
        show(ring)
        queueMicrotask(publish)
        return changes
      }
      if (ringChanged) lag()
      scheduleBlock()
      return changes
    },
    settled(phase) {
      if (phase !== next) return
      show(phase)
      publish()
    },
    start() {
      lag()
      scheduleBlock()
      return stop
    },
  }
}
