// What the page hears of the app's lifecycle, and the work it asks the app to hold background time
// for (internal-docs/mobile/README.md, "Leaving the app").
import type { Pace } from "@obsidion/core/cadence"
import { bestEffortSync } from "@obsidion/core/errors"
import { memoryStore, until, type ReadonlyStore } from "@obsidion/front-core/headless"
import type { AppEvent, BusyWork, EngineBusy, HeldWork } from "../protocol"

export interface Lifecycle {
  /** False while the app is in the background, where the page's polls pause. */
  visible: ReadonlyStore<boolean>
  /** Absent while no work runs. */
  busy: ReadonlyStore<EngineBusy | undefined>
  hear(event: AppEvent): void
  /**
   * Runs `run` while the app holds background time for it. `expired` aborts when iOS ends that time
   * first: the work pauses with the app and goes on when it returns, unless iOS ends the app. Telling
   * the app is best effort, so a throw there never stops the work or changes its outcome.
   */
  backgroundWork<T>(reason: HeldWork, run: (expired: AbortSignal) => Promise<T>): Promise<T>
  /**
   * Settles once no deposit address waits for its broadcast. The iOS app calls it each time it is
   * left: WebKit runs the page in the background only while a call from the app is in flight, and
   * drops those in flight when it suspends the page.
   */
  stay(): Promise<void>
}

/** The work that is a payment, whose notice says when it paused. */
const PAYMENTS: Record<BusyWork, true> = {
  send: true,
  createPaylink: true,
  claimPaylink: true,
  cancelPaylink: true,
  withdraw: true,
  investWithdraw: true,
  moveSavings: true,
}

/**
 * The lifecycle the app reports. `hold` tells the app that work began, with true, and that the last
 * of it ended. A plain browser has no app to tell.
 */
export function createLifecycle(
  pace: Pick<Pace, "wake">,
  hold: (held: boolean) => void = () => {},
): Lifecycle {
  const visible = memoryStore(true)
  const busy = memoryStore<EngineBusy | undefined>(undefined)
  const running: { reason: HeldWork; expired: AbortController }[] = []
  const publish = () =>
    busy.set(
      running.length === 0
        ? undefined
        : {
            work: running.map(({ reason }) => reason),
            ...(running.some(
              ({ reason, expired }) => reason in PAYMENTS && expired.signal.aborted,
            ) && {
              interrupted: true,
            }),
          },
    )
  return {
    visible: visible.readonly,
    busy: busy.readonly,
    hear(event) {
      if (event === "expired") {
        for (const { expired } of running) expired.abort()
        return publish()
      }
      const shown = event === "foreground"
      if (shown === visible.get()) return
      // A poll's timer froze with the page, so what it watches may have changed long ago. The wake
      // comes first: a Task or Query that showing runs would otherwise count it as missed, and run
      // twice.
      if (shown) pace.wake()
      visible.set(shown)
    },
    async stay() {
      await until(busy, (running) => !running?.work.includes("depositAddress") || undefined)
    },
    async backgroundWork(reason, run) {
      const work = { reason, expired: new AbortController() }
      running.push(work)
      if (running.length === 1) bestEffortSync("unknown", () => hold(true), undefined)
      bestEffortSync("unknown", publish, undefined)
      try {
        return await run(work.expired.signal)
      } finally {
        running.splice(running.indexOf(work), 1)
        if (running.length === 0) bestEffortSync("unknown", () => hold(false), undefined)
        bestEffortSync("unknown", publish, undefined)
      }
    },
  }
}
