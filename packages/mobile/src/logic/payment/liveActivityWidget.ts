import type { LiveActivity, LiveActivityFactory } from "expo-widgets"
import { endedCopy, type LiveNotificationCopy } from "./liveNotificationCopy.ts"

/**
 * What the payment's Live Activity shows (src/views/LiveActivityWidget/LiveActivityWidget.tsx): the
 * payment's live notification copy, and `since`, when the activity began, in ms since the epoch,
 * which it counts up from by itself. It says `stalled` once the app stopped telling it, as when
 * iOS suspended the app.
 */
export interface LiveActivityWidgetProps extends LiveNotificationCopy {
  since: number
}

export interface LiveActivityWidget {
  /**
   * Shows the payment's live notification copy while it runs. Copy that says how it ended, or null,
   * stops the beat and leaves the end to `ended`.
   */
  describe(words: LiveNotificationCopy | null): void
  /**
   * Whether iOS holds the payment as a continued processing task (the native module's
   * `onWorkHeld`), which shows its own card in the Dynamic Island and on the Lock Screen. While it
   * does, this activity ends and shows nothing more of the payment, so the phone shows one card.
   * When iOS ends that task first, or the person stops it, the activity starts again at the next
   * step the app describes, which iOS allows only with the app in front.
   */
  held(byIos: boolean): void
  /** The app can no longer follow the payment while the person is away. */
  stalled(): void
  /**
   * The work the app described ended, `sent` or not, as iOS's own card heard it (the native
   * module's `onWorkEnded`), so both cards end on the same word.
   */
  ended(sent: boolean): void
}

export interface ActivityClock {
  now(): number
  /** Runs `run` every `ms`. Returns the stop. */
  every(run: () => void, ms: number): () => void
  /** Runs `run` once, `ms` from now. */
  after(run: () => void, ms: number): void
}

/**
 * How long the activity counts as current with no word from the app. The app tells it again while
 * it runs, so once iOS suspends the app the activity says to open it by itself (Niall, 2026-12-02).
 */
export const CURRENT_MS = 20_000
/** How often the app tells the activity that its words are still current. */
export const BEAT_MS = 10_000
/**
 * How long a payment that ended while the person was away keeps its activity running, saying how it
 * ended: iOS takes an activity out of the Dynamic Island once it ends (Niall, 2026-12-02).
 */
export const ENDED_HELD_MS = 5_000
/** How long a payment that ended while the person was away shows how, as Android's notification does. */
export const ENDED_SHOWN_MS = 60_000

const clock: ActivityClock = {
  now: () => Date.now(),
  every(run, ms) {
    const id = setInterval(run, ms)
    return () => clearInterval(id)
  },
  after(run, ms) {
    setTimeout(run, ms)
  },
}

/** iOS refuses an activity's update or end only once it went, which leaves nothing to do. */
const ignore = () => {}

/**
 * The payment's own Live Activity on iOS, in the Dynamic Island and on the Lock Screen, from its
 * live notification copy (internal-docs/mobile/README.md, "Leaving the app"). It starts with the payment's
 * first words, which come while the app is in front, as iOS requires, and it tries again at each
 * new step while iOS refuses it. It ends when the native module says the work ended, as iOS's own
 * card does: at once with the app in front. Otherwise it says how in the Dynamic Island for a few
 * seconds, and then on the Lock Screen for a minute. Activities a previous run of the app left end
 * at once, since nothing follows them.
 */
export function showLiveActivityWidget(
  factory: Pick<LiveActivityFactory<LiveActivityWidgetProps>, "start" | "getInstances">,
  inFront: () => boolean,
  { now, every, after } = clock,
): LiveActivityWidget {
  for (const leftover of factory.getInstances()) void leftover.end("immediate").catch(ignore)
  let activity: LiveActivity<LiveActivityWidgetProps> | undefined
  /** iOS shows its own card for the payment, until the payment ends or iOS ends that card. */
  let iosCard = false
  let props: LiveActivityWidgetProps | undefined
  /** Stops the beat that tells the activity its words are still current, while it beats. */
  let beating: (() => void) | undefined
  const stopBeating = () => {
    beating?.()
    beating = undefined
  }
  const staleDate = () => new Date(now() + CURRENT_MS)
  return {
    describe(words) {
      stopBeating()
      if (!words || words.outcome || iosCard) return
      props = { ...words, since: props?.since ?? now() }
      try {
        if (activity) void activity.update(props, staleDate()).catch(ignore)
        else activity = factory.start(props, undefined, staleDate())
      } catch {
        return
      }
      beating = every(() => {
        if (activity && props) void activity.update(props, staleDate()).catch(ignore)
      }, BEAT_MS)
    },
    held(byIos) {
      iosCard = byIos
      if (!byIos) return
      stopBeating()
      void activity?.end("immediate").catch(ignore)
      activity = undefined
    },
    stalled() {
      if (!activity || !props) return
      stopBeating()
      void activity.update(props, new Date(now() - 1)).catch(ignore)
    },
    ended(sent) {
      stopBeating()
      iosCard = false
      const ending = activity
      const last = props
      activity = undefined
      props = undefined
      if (!ending || !last) return
      const final = { ...endedCopy(last, sent ? "sent" : "failed"), since: last.since }
      if (inFront()) return void ending.end("immediate", final).catch(ignore)
      void ending.update(final).catch(ignore)
      after(() => {
        const policy = inFront() ? "immediate" : { after: new Date(now() + ENDED_SHOWN_MS) }
        void ending.end(policy, final).catch(ignore)
      }, ENDED_HELD_MS)
    },
  }
}
