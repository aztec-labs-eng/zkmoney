import type { EngineProtection, EngineReply } from "@obsidion/mobile-engine/protocol"
import { returnsFromBackground } from "../activity/activity.ts"
import type { AppFront } from "../payment/showingWork.ts"

/** How long a failed read waits before it runs again, doubled for each try, and how many tries. */
export interface ProtectionRetries {
  retryMs: number
  retries: number
}

/**
 * Reads the account's keys and tells `heard` each answer. A failed read runs again a few times. The
 * keys are read again each time the app comes back from the background, since a change to Face ID
 * or the fingerprints in the phone's settings stops this phone's phone key. Returns the stop.
 */
export function followProtection(
  read: () => Promise<EngineReply<"accountProtection">>,
  front: AppFront & { readonly currentState?: string | null },
  heard: (keys: EngineProtection) => void,
  { retryMs, retries }: ProtectionRetries,
): () => void {
  let turn = 0
  let again: ReturnType<typeof setTimeout> | undefined
  const start = () => {
    clearTimeout(again)
    const mine = ++turn
    const attempt = (tries: number) =>
      void read().then((reply) => {
        if (mine !== turn) return
        if (reply.ok) heard(reply.value)
        else if (tries < retries) again = setTimeout(() => attempt(tries + 1), retryMs * 2 ** tries)
      })
    attempt(0)
  }
  const returned = returnsFromBackground(front.currentState)
  const listener = front.addEventListener("change", (state) => {
    if (returned(state)) start()
  })
  start()
  return () => {
    turn++
    clearTimeout(again)
    listener.remove()
  }
}
