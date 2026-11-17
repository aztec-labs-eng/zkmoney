// What the page hears of the app's lifecycle, and the work it asks the app to hold background time
// for (docs/mobile/README.md, "Leaving the app").
import type { Pace } from "@obsidion/core/cadence"
import { bestEffortSync } from "@obsidion/core/errors"
import { memoryStore, type ReadonlyStore } from "@obsidion/front-core"
import type { AppEvent, BusyWork, EngineBusy } from "../protocol"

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
  backgroundWork<T>(reason: BusyWork, run: (expired: AbortSignal) => Promise<T>): Promise<T>
  /**
   * Has the app hold background time while `keep` reads true, alongside `backgroundWork`'s, until
   * the returned function stops it. The page feeds it the operation it proves (`account.operation`'s
   * `keep` line), so every flow that runs an operation holds the time with no call of its own.
   */
  holdWhile(keep: ReadonlyStore<boolean>): () => void
}

/**
 * The lifecycle the app reports. `hold` tells the app that the page needs background time, with
 * true, and that it no longer does. A plain browser has no app to tell.
 */
export function createLifecycle(
  pace: Pick<Pace, "wake">,
  hold: (held: boolean) => void = () => {},
): Lifecycle {
  const visible = memoryStore(true)
  const busy = memoryStore<EngineBusy | undefined>(undefined)
  const running: { reason: BusyWork; expired: AbortController }[] = []
  const keeping = new Set<ReadonlyStore<boolean>>()
  let held = false
  // One hold for all of it: the app hears true when the first need starts and false when the last
  // ends.
  const sync = () => {
    const needed = running.length > 0 || [...keeping].some((keep) => keep.get())
    if (needed === held) return
    held = needed
    bestEffortSync(() => hold(needed), undefined)
  }
  const publish = () =>
    busy.set(
      running.length === 0
        ? undefined
        : {
            work: running.map(({ reason }) => reason),
            ...(running.some(({ expired }) => expired.signal.aborted) && { interrupted: true }),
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
    async backgroundWork(reason, run) {
      const work = { reason, expired: new AbortController() }
      running.push(work)
      sync()
      bestEffortSync(publish, undefined)
      try {
        return await run(work.expired.signal)
      } finally {
        running.splice(running.indexOf(work), 1)
        sync()
        bestEffortSync(publish, undefined)
      }
    },
    holdWhile(keep) {
      keeping.add(keep)
      const stop = keep.subscribe(sync)
      sync()
      return () => {
        stop()
        keeping.delete(keep)
        sync()
      }
    },
  }
}
