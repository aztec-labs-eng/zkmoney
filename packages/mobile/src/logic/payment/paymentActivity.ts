import type { LiveActivity, LiveActivityFactory } from "expo-widgets"
import type { AwayWords } from "./payment.ts"

/** What the payment's Live Activity shows (src/views/PaymentActivity/PaymentActivity.tsx). */
export interface PaymentActivityProps {
  /** The work, which for a send names its amount and payee: "Sending $25.00 to @leo". */
  title: string
  /** The step as the pay sheet says it, or how the payment ended. */
  step: string
  /** What the activity says once the app stopped telling it, as when iOS suspended the app. */
  stale: string
  done: number
  total: number
  outcome?: "sent" | "failed"
  /** When the activity began, in ms since the epoch: it counts up from then by itself. */
  since: number
}

export interface PaymentActivity {
  /** Shows the payment's away words, ends the activity with its outcome, or ends it at null. */
  describe(words: AwayWords | null): void
  /** The app can no longer follow the payment while the person is away. */
  stalled(): void
}

export interface ActivityClock {
  now(): number
  /** Runs `run` every `ms`. Returns the stop. */
  every(run: () => void, ms: number): () => void
}

/**
 * How long the activity counts as current with no word from the app. The app tells it again while
 * it runs, so once iOS suspends the app the activity says to open it by itself (Niall, 2026-12-02).
 */
export const CURRENT_MS = 20_000
/** How often the app tells the activity that its words are still current. */
export const BEAT_MS = 10_000
/** How long a payment that ended while the person was away shows how, as Android's notification does. */
export const ENDED_SHOWN_MS = 60_000

const clock: ActivityClock = {
  now: () => Date.now(),
  every(run, ms) {
    const id = setInterval(run, ms)
    return () => clearInterval(id)
  },
}

/** iOS refuses an activity's update or end only once it went, which leaves nothing to do. */
const ignore = () => {}

/**
 * The payment's own Live Activity on iOS, in the Dynamic Island and on the Lock Screen, from its
 * away words (docs/mobile/README.md, "Leaving the app"). It starts with the payment's first words,
 * which come while the app is in front, as iOS requires, and it tries again at each new step while
 * iOS refuses it. It ends at once when the payment ends with the app in front, or goes. Activities a
 * previous run of the app left end at once, since nothing follows them.
 */
export function showPaymentActivity(
  factory: Pick<LiveActivityFactory<PaymentActivityProps>, "start" | "getInstances">,
  inFront: () => boolean,
  { now, every } = clock,
): PaymentActivity {
  for (const left of factory.getInstances()) void left.end("immediate").catch(ignore)
  let activity: LiveActivity<PaymentActivityProps> | undefined
  let props: PaymentActivityProps | undefined
  let stopBeat: (() => void) | undefined
  const quiet = () => {
    stopBeat?.()
    stopBeat = undefined
  }
  const current = () => new Date(now() + CURRENT_MS)
  return {
    describe(words) {
      quiet()
      if (!words || words.outcome) {
        if (activity) {
          const policy =
            words && !inFront() ? { after: new Date(now() + ENDED_SHOWN_MS) } : "immediate"
          const ended =
            words && props
              ? { ...props, step: words.subtitle, done: words.done, outcome: words.outcome }
              : undefined
          void activity.end(policy, ended).catch(ignore)
        }
        activity = undefined
        props = undefined
        return
      }
      props = {
        title: words.title,
        step: words.subtitle,
        stale: words.stalled,
        done: words.done,
        total: words.total,
        since: props?.since ?? now(),
      }
      try {
        if (activity) void activity.update(props, current()).catch(ignore)
        else activity = factory.start(props, undefined, current())
      } catch {
        return
      }
      stopBeat = every(() => {
        if (activity && props) void activity.update(props, current()).catch(ignore)
      }, BEAT_MS)
    },
    stalled() {
      if (!activity || !props) return
      quiet()
      void activity.update(props, new Date(now() - 1)).catch(ignore)
    },
  }
}
