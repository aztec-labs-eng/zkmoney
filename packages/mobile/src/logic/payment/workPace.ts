import type { BusyWork } from "@obsidion/mobile-engine/protocol"
import type { AppFront } from "./showingWork.ts"
import type { LiveNotificationCopy } from "./liveNotificationCopy.ts"

/** How long one of a payment's steps usually takes on this phone, in seconds, and its proof steps. */
export interface StepPace {
  /** With the app in front. */
  front: number
  /** With the app away, where iOS gives the native prover far less of the phone. */
  away: number
  /** How many proof steps the native prover streams in it, when known. */
  parts?: number
}

/** What the pace needs of the native module (modules/wallet-engine/index.ts), which may lack it. */
export interface WorkPaceNative {
  workPace?(): string | null
  setWorkPace?(json: string): void
}

export interface WorkPace {
  /** Each of `total` steps of `kind`, as this phone has learned them, from the seeds until then. */
  estimate(kind: BusyWork, total: number): StepPace[]
  /**
   * `step` of `total` of `kind` took `seconds`, all of it with the app `away` or all in front, or
   * undefined when it moved between them, with `parts` proof steps streamed in it.
   */
  record(
    kind: BusyWork,
    step: number,
    total: number,
    seconds: number,
    away: boolean | undefined,
    parts: number,
  ): void
}

/** How much the newest time counts toward a step's usual time. */
export const NEWEST = 0.3
/**
 * A step that took longer most likely waited on a page iOS suspended, until the person returned, so
 * its time is left out.
 */
export const LONGEST_S = 300

/**
 * Wallet's notice shows a proving payment's progress as a ring. Off unless
 * `EXPO_PUBLIC_PAYMENT_PROGRESS=true` at build time.
 */
export const PROGRESS = process.env.EXPO_PUBLIC_PAYMENT_PROGRESS === "true"

/** Where the ring stops while the payment runs, so it never reads as done before it is. */
const MOST = 0.95

/**
 * How far a payment whose steps began at `since` has come at `now`, from 0 to 1, from their times
 * in front: 90% by then, as iOS's bar creeps (`BackgroundTask.swift`), then ever slower, up to 95%.
 */
export const progressOf = (pace: readonly StepPace[], since: number, now: number) =>
  Math.min(
    MOST,
    1 - 0.1 ** ((now - since) / 1000 / pace.reduce((sum, step) => sum + step.front, 0)),
  )

/**
 * A step's time before this phone has one: about twice what an iPhone 17 Pro took on 2026-12-03 in
 * front, from Proving privately to sending, 6 to 12 seconds for a send, and 35 seconds for proving
 * away, where the native prover ran 5 to 10 times slower (Niall, 2026-12-03). The last step is
 * sending, which took 0.1 seconds.
 */
export function seed(kind: BusyWork, step: number, total: number): StepPace {
  if (step === total - 1) return { front: 1, away: 2 }
  const parts = SEED_PARTS[kind]
  return { front: kind === "send" ? 14 : 18, away: 35, ...(step === 0 && parts && { parts }) }
}

/** The proof steps each kind streamed while proving on 2026-12-03. */
const SEED_PARTS: Partial<Record<BusyWork, number>> = { send: 8, withdraw: 10, createPaylink: 14 }

/** The pace the native module keeps for the app, learned from each payment that finishes a step. */
export function createWorkPace(native: WorkPaceNative): WorkPace {
  let learned: Record<string, StepPace> = {}
  try {
    const kept: unknown = JSON.parse(native.workPace?.() ?? "{}")
    if (kept && typeof kept === "object") learned = kept as Record<string, StepPace>
  } catch {
    // A pace that doesn't read starts again from the seeds.
  }
  const key = (kind: BusyWork, step: number, total: number) => `${kind}.${total}.${step}`
  const stepPace = (kind: BusyWork, step: number, total: number): StepPace => ({
    ...seed(kind, step, total),
    ...learned[key(kind, step, total)],
  })
  return {
    estimate: (kind, total) =>
      Array.from({ length: total }, (_, step) => stepPace(kind, step, total)),
    record(kind, step, total, seconds, away, parts) {
      const pace = stepPace(kind, step, total)
      if (parts > 0) pace.parts = parts
      if (away !== undefined && seconds > 0 && seconds <= LONGEST_S) {
        const place = away ? "away" : "front"
        pace[place] += (seconds - pace[place]) * NEWEST
      }
      learned = { ...learned, [key(kind, step, total)]: pace }
      native.setWorkPace?.(JSON.stringify(learned))
    },
  }
}

/** Hears the payment's Live Activity words, the app's place, and the native prover's proof steps. */
export interface WorkTiming {
  /**
   * The payment's words, and `since`, when its step began by the payment's own clock
   * (`EnginePayment.since`), which Wallet's countdown also runs from.
   */
  saw(words: LiveNotificationCopy | null, since?: number): void
  provedPart(): void
  /** Stops hearing the app's place. */
  stop(): void
}

/**
 * Times each step of the payment the Live Activity describes, from its words, and records it in
 * `pace` once the next step starts, or once the payment was sent. A step that fails teaches nothing;
 * a step that finished before it keeps what it taught, since its time was the phone's all the same.
 */
export function followWorkPace(pace: WorkPace, front: AppFront, now = Date.now): WorkTiming {
  let away = false
  let running:
    | {
        kind: BusyWork
        done: number
        total: number
        since: number
        front: boolean
        away: boolean
        parts: number
      }
    | undefined
  const finish = (at: number) => {
    if (!running) return
    const { kind, done, total, since, parts } = running
    const place = running.front && running.away ? undefined : running.away
    pace.record(kind, done, total, (at - since) / 1000, place, parts)
  }
  const { remove } = front.addEventListener("change", (state) => {
    away = state === "background"
    if (running) running[away ? "away" : "front"] = true
  })
  return {
    saw(words, at = now()) {
      if (!words || words.outcome) {
        if (words?.outcome === "sent") finish(at)
        running = undefined
        return
      }
      // A step is timed from its last beat: in the first, preparing and the passkey wait on the
      // network and the person, and only proving is the phone's own time.
      if (running?.kind === words.kind && running.done === words.done && running.since === at)
        return
      if (running?.kind === words.kind && running.done < words.done) finish(at)
      running = {
        kind: words.kind,
        done: words.done,
        total: words.total,
        since: at,
        front: !away,
        away,
        parts: 0,
      }
    },
    provedPart() {
      if (running) running.parts += 1
    },
    stop: remove,
  }
}
