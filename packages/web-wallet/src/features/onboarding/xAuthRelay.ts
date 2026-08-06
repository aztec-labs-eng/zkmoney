/**
 * Same-origin relay between the X sign-in popup and the window that opened it.
 *
 * `window.opener` is unusable for this: the app sends COOP `same-origin` to earn cross-origin
 * isolation (SharedArrayBuffer → multithreaded bb.js proving), so navigating the popup to x.com
 * swaps browsing-context groups and severs the link BOTH ways — the popup sees no `opener`, and the
 * opener's handle reports `closed` while the popup is plainly still open. `localStorage` is scoped
 * to the origin rather than the group, so it still crosses; the `storage` event fires in the opener
 * and a direct read covers anything that swallows the event.
 *
 * Liveness has one unavoidable blind spot. Only the callback document is ours, so the beacon can
 * report the popup alive after X redirects back — while the user is on x.com's consent page no code
 * of ours runs there, and nothing can distinguish "still deciding" from "window closed". Abandoned
 * consent is caught by the caller's cancel, not by this.
 */

import {
  X_RELAY_ALIVE_KEY as ALIVE_KEY,
  X_RELAY_BEAT_INTERVAL_MS as BEAT_INTERVAL_MS,
  X_RELAY_RESULT_KEY as RESULT_KEY,
} from "./xAuthCallbackPage"

/** Missed beats tolerated before the opener calls an already-returned popup gone. */
export const ALIVE_TIMEOUT_MS = 2_000

export interface XRelayResult {
  code?: string
  state?: string
  error?: string
}

/** Stale keys from an abandoned attempt would resolve the next one instantly. */
export function clearRelay(): void {
  localStorage.removeItem(RESULT_KEY)
  localStorage.removeItem(ALIVE_KEY)
}

export function publishResult(result: XRelayResult): void {
  localStorage.setItem(RESULT_KEY, JSON.stringify(result))
}

/** Malformed JSON is treated as absent — a half-written value must not reject the flow. */
export function readResult(): XRelayResult | undefined {
  const raw = localStorage.getItem(RESULT_KEY)
  if (!raw) return undefined
  try {
    return JSON.parse(raw) as XRelayResult
  } catch {
    return undefined
  }
}

/** Runs in the callback window; returns the stop handle. */
export function startAliveBeacon(): () => void {
  const beat = () => localStorage.setItem(ALIVE_KEY, String(Date.now()))
  beat()
  const timer = setInterval(beat, BEAT_INTERVAL_MS)
  return () => clearInterval(timer)
}

/** Milliseconds since the callback last reported in, or undefined if it never has. */
export function msSinceAlive(): number | undefined {
  const raw = localStorage.getItem(ALIVE_KEY)
  if (!raw) return undefined
  const at = Number(raw)
  return Number.isFinite(at) ? Date.now() - at : undefined
}

export const X_RELAY_KEYS = { result: RESULT_KEY, alive: ALIVE_KEY } as const

/**
 * How long a beating callback may go without a published result. The callback publishes before its
 * first beat, so a beacon still empty past this is a document that half-ran.
 */
export const RESULT_GRACE_MS = 10_000

/** What a poll tick makes of the beacon while no result has been published. */
export type BeaconVerdict = "wait" | "cancelled" | "no-code"

/**
 * Reads the beacon across polls on behalf of a waiting opener.
 *
 * Silence is the ambiguous case and stays "wait": no code of ours runs on x.com, so a callback that
 * has never reported in is indistinguishable from a user still on the consent screen. `everSeen`
 * exists so the caller can say which of the two ran out the clock — only one of them is worth
 * telling the user to act on.
 */
export function createBeaconWatcher(now: () => number = Date.now): {
  tick: () => BeaconVerdict
  everSeen: () => boolean
} {
  let firstSeenAt: number | undefined
  return {
    tick: () => {
      const since = msSinceAlive()
      if (since === undefined) return "wait"
      firstSeenAt ??= now()
      if (since > ALIVE_TIMEOUT_MS) return "cancelled"
      return now() - firstSeenAt > RESULT_GRACE_MS ? "no-code" : "wait"
    },
    everSeen: () => firstSeenAt !== undefined,
  }
}
