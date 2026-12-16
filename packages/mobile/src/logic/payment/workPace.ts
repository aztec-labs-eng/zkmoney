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
   * `step` of `total` of `kind` took `took` seconds with the app in front and away, with `parts`
   * proof steps streamed in it.
   */
  record(kind: BusyWork, step: number, total: number, took: StepTook, parts: number): void
}

/** The seconds a step ran with the app in front and away. */
export interface StepTook {
  front: number
  away: number
}

/** How much the newest time counts toward a step's usual time. */
export const NEWEST = 0.3
/**
 * A step that took longer most likely waited on a page iOS suspended, until the person returned, so
 * its time is left out.
 */
export const LONGEST_S = 300

/**
 * The payment notice shows a proving payment's progress as a ring. Off unless
 * `EXPO_PUBLIC_PAYMENT_PROGRESS=true` at build time.
 */
export const PROGRESS = process.env.EXPO_PUBLIC_PAYMENT_PROGRESS === "true"

/** Where the ring stops while the payment runs, so it never reads as done before it is. */
const MOST = 0.95

/** How much of a step the ring and the phones' bars have covered by the time it usually takes. */
const BY_USUAL = 0.9

/** How much is left of a stretch after `seconds`, when `usual` seconds leave `1 - BY_USUAL`. */
const left = (seconds: number, usual: number) => (1 - BY_USUAL) ** (seconds / Math.max(usual, 1))

/**
 * How far a payment whose steps began at `since` has come at `now`, from 0 to 1, from their times
 * in front: 90% by then, as the phones' bars creep (`workBar`), then ever slower, up to 95%.
 */
export const progressOf = (pace: readonly StepPace[], since: number, now: number) =>
  Math.min(
    MOST,
    1 -
      left(
        (now - since) / 1000,
        pace.reduce((sum, step) => sum + step.front, 0),
      ),
  )

/**
 * The bar iOS's Live Activity and Android's notification draw, in whole units: where each step
 * starts on it, and its end last, as wide as the step usually takes in front. Each second the
 * phone moves it on by a step's `front` or `away` share of what is left before the step's end,
 * wherever the app is, and by at least one unit, keeping `tail` units at the end for one each
 * second. A step `waiting` for its work goes no further than `waitingEnd`. Each proof step moves
 * it to that share of the step's `parts`. It never reaches the next step by itself.
 */
export interface WorkBar {
  marks: number[]
  steps: { front: number; away: number; parts?: number }[]
  waitingEnd: number
  tail: number
}

/** The bar's units for each second a step usually takes. */
const UNITS_PER_SECOND = 10_000
/**
 * The units at a step's end the phones keep for one each second, so the bar moves on for at least
 * 10 minutes in a step that lasts that long. iOS ends a task whose bar stands still.
 */
const TAIL = 600
/** The share of the first step that preparing and the passkey creep through before the work. */
const WAITING_SHARE = 0.1

/** The bar for a payment whose steps take `pace`. */
export function workBar(pace: readonly StepPace[]): WorkBar {
  const marks = [0]
  for (const step of pace)
    marks.push(marks[marks.length - 1] + Math.round(Math.max(step.front, 1) * UNITS_PER_SECOND))
  const share = (usual: number) => 1 - left(1, usual)
  return {
    marks,
    steps: pace.map(({ front, away, parts }) => ({
      front: share(front),
      away: share(away),
      ...(parts && { parts }),
    })),
    waitingEnd: Math.round((marks[1] ?? 0) * WAITING_SHARE),
    tail: TAIL,
  }
}

/**
 * A step's time before this phone has one: about twice what an iPhone 17 Pro took on 2026-12-03 in
 * front, from Making your payment private to sending, 6 to 12 seconds for a send, and 35 seconds
 * for proving away, where the native prover ran 5 to 10 times slower (Niall, 2026-12-03). The last
 * step is sending, which took 0.1 seconds.
 */
export function seed(kind: BusyWork, step: number, total: number): StepPace {
  if (step === total - 1) return { front: 1, away: 2 }
  const parts = SEED_PARTS[kind]
  return { front: kind === "send" ? 14 : 18, away: 35, ...(step === 0 && parts && { parts }) }
}

/** The proof steps each kind streamed while proving on 2026-12-03. */
const SEED_PARTS: Partial<Record<BusyWork, number>> = { send: 8, withdraw: 10, createPaylink: 14 }

/**
 * A step's time away, from one that ran in front first: the share of the step it covered there at
 * its usual pace, and the rest away. Only when at least this much was left for away, as an earlier
 * move says too little of the time away.
 */
const LEFT_AWAY = 0.5

/** Under this many seconds in one place, a step counts as all in the other. */
const MOMENT_S = 0.5

const seconds = (value: unknown): value is number =>
  typeof value === "number" && value > 0 && value <= LONGEST_S

/**
 * The pace the phone kept, with only the times and proof steps that read: a pace that doesn't read
 * starts again from the seeds.
 */
function readPace(json: string | null | undefined): Record<string, Partial<StepPace>> {
  try {
    const kept: unknown = JSON.parse(json ?? "{}")
    if (!kept || typeof kept !== "object") return {}
    return Object.fromEntries(
      Object.entries(kept as Record<string, Partial<Record<keyof StepPace, unknown>>>).map(
        ([key, { front, away, parts } = {}]) => [
          key,
          {
            ...(seconds(front) && { front }),
            ...(seconds(away) && { away }),
            ...(Number.isInteger(parts) && (parts as number) > 0 && { parts: parts as number }),
          },
        ],
      ),
    )
  } catch {
    return {}
  }
}

/**
 * The pace the native module keeps for the app, learned from each payment that finishes a step. It
 * keeps only what it learned, so the seeds of a later release still reach this phone.
 */
export function createWorkPace(native: WorkPaceNative): WorkPace {
  let learned = readPace(native.workPace?.())
  const key = (kind: BusyWork, step: number, total: number) => `${kind}.${total}.${step}`
  const stepPace = (kind: BusyWork, step: number, total: number): StepPace => ({
    ...seed(kind, step, total),
    ...learned[key(kind, step, total)],
  })
  return {
    estimate: (kind, total) =>
      Array.from({ length: total }, (_, step) => stepPace(kind, step, total)),
    record(kind, step, total, took, parts) {
      const usual = stepPace(kind, step, total)
      const next = { ...learned[key(kind, step, total)] }
      if (parts > 0) next.parts = parts
      const learn = (place: "front" | "away", took: number) => {
        if (seconds(took)) next[place] = usual[place] + (took - usual[place]) * NEWEST
      }
      const left = 1 - took.front / usual.front
      if (took.away < MOMENT_S) learn("front", took.front + took.away)
      else if (took.front < MOMENT_S) learn("away", took.front + took.away)
      else if (left >= LEFT_AWAY) learn("away", took.away / left)
      learned = { ...learned, [key(kind, step, total)]: next }
      native.setWorkPace?.(JSON.stringify(learned))
    },
  }
}

/** Hears the payment's Live Activity words, the app's place, and the native prover's proof steps. */
export interface WorkTiming {
  /**
   * The payment's words, and `since`, when its step began by the payment's own clock
   * (`EnginePayment.since`), which the payment notice's ring also runs from.
   */
  saw(words: LiveNotificationCopy | null, since?: number): void
  provedPart(): void
  /** Whether the app went to the background during the step that began at `since`. */
  leftDuring(since: number): boolean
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
        /** The milliseconds it ran away until the app last returned, and since when it is away. */
        awayMs: number
        awayFrom?: number
        parts: number
      }
    | undefined
  const finish = (at: number) => {
    if (!running) return
    const { kind, done, total, since, awayFrom, parts } = running
    const awayMs = running.awayMs + (awayFrom === undefined ? 0 : at - awayFrom)
    pace.record(
      kind,
      done,
      total,
      { front: (at - since - awayMs) / 1000, away: awayMs / 1000 },
      parts,
    )
  }
  front.addEventListener("change", (state) => {
    away = state === "background"
    if (!running) return
    const at = now()
    if (away) running.awayFrom ??= Math.max(at, running.since)
    else if (running.awayFrom !== undefined) {
      running.awayMs += Math.max(0, at - running.awayFrom)
      running.awayFrom = undefined
    }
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
        awayMs: 0,
        ...(away && { awayFrom: at }),
        parts: 0,
      }
    },
    provedPart() {
      if (running) running.parts += 1
    },
    leftDuring: (since) =>
      running?.since === since && (running.awayMs > 0 || running.awayFrom !== undefined),
  }
}
