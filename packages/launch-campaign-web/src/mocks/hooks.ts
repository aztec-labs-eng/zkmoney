import { useSyncExternalStore } from "react"
import { readDevOverrides } from "../campaign/devHarness"
import {
  isAddressClaimed,
  lookupRoles,
  MOCK_LATENCY_MS,
  MOCK_QUEUE_STATUS,
  MOCK_WAITLIST_STATS,
  type QueueStatus,
  type RoleLookupResult,
  type SignOutcome,
  type WaitlistStats,
} from "."

/** Read once: the overrides come from the URL, which does not change without a reload. */
const dev = readDevOverrides()

const TICK_MS = 8000

/**
 * A mocked live value. One interval feeds every subscriber, so screens that read the same value
 * always agree — and it survives a screen change, which a per-component `useState` would not.
 * A real implementation subscribes to the queue service (ULT-453).
 */
function createTickingStore<T>(initial: T, tick: (current: T) => T) {
  let value = initial
  let timer: number | null = null
  const listeners = new Set<() => void>()
  return {
    get: () => value,
    subscribe(listener: () => void) {
      listeners.add(listener)
      timer ??= window.setInterval(() => {
        value = tick(value)
        listeners.forEach((notify) => notify())
      }, TICK_MS)
      return () => {
        listeners.delete(listener)
        if (listeners.size === 0 && timer !== null) {
          window.clearInterval(timer)
          timer = null
        }
      }
    },
  }
}

const queueStore = createTickingStore(MOCK_QUEUE_STATUS, (current) => ({
  ...current,
  position: Math.max(1, current.position - 3),
  spotsGainedToday: current.spotsGainedToday + 3,
}))

/**
 * Rolling 24-hour join count. Because the window slides, the figure can fall as old joins age out
 * as well as rise — unlike a daily snapshot, which would only ever step up.
 */
const waitlistStore = createTickingStore(MOCK_WAITLIST_STATS, (current) => ({
  joinedLast24h: Math.max(1, current.joinedLast24h + Math.round(Math.random() * 6) - 2),
}))

export function useQueueStatus(): QueueStatus {
  return useSyncExternalStore(queueStore.subscribe, queueStore.get)
}

export function useWaitlistStats(): WaitlistStats {
  return useSyncExternalStore(waitlistStore.subscribe, waitlistStore.get)
}

function delay(ms: number): Promise<void> {
  return new Promise((resolve) => window.setTimeout(resolve, ms))
}

/** Role lookup for `address`, honouring a `?lookup=` override. */
export async function fetchRoleLookup(address: string): Promise<RoleLookupResult> {
  await delay(MOCK_LATENCY_MS.lookup)
  switch (dev.lookup) {
    case "notFound":
      return { kind: "notFound" }
    case "oneRole":
      return { kind: "found", roles: ["pastZkMoney"] }
    case "twoRoles":
      return { kind: "found", roles: ["pastZkMoney", "aztecSale"] }
    case null:
      return lookupRoles(address)
  }
}

/** The signature attempt. `address` is empty on the connect-wallet path. */
export async function submitSignature(address: string): Promise<SignOutcome> {
  await delay(MOCK_LATENCY_MS.signing)
  if (dev.sign) return dev.sign
  return isAddressClaimed(address) ? "alreadyClaimed" : "verified"
}
