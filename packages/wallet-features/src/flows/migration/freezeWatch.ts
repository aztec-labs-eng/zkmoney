import { bestEffort } from "@obsidion/core/errors"
import type { OxideEnvTuple } from "@obsidion/core/types"
import type { Address, PublicClient } from "viem"
import { portalContract } from "@obsidion/front-core/headless"
import type { Pace } from "@obsidion/core/cadence"

export const FREEZE_POLL_MS = 30_000

export function watchForFreeze(
  publicClient: PublicClient,
  tuples: readonly OxideEnvTuple[],
  onFrozen: () => void,
  pace: Pick<Pace, "every">,
  intervalMs = FREEZE_POLL_MS,
  isFrozen = (tuple: OxideEnvTuple) =>
    portalContract(publicClient, tuple.portal as Address).isFrozen(),
): () => void {
  let stopped = false
  const poll = async () => {
    const frozen = await Promise.all(tuples.map((t) => bestEffort("unknown", isFrozen(t))))
    if (stopped || !frozen.some(Boolean)) return
    stop()
    onFrozen()
  }
  // eslint-disable-next-line local/timer-in-view -- ZKM-1625
  const id = pace.every(intervalMs, poll)
  const stop = () => {
    stopped = true
    id()
  }
  return stop
}

export function pause(ms: number, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    const done = () => {
      clearTimeout(timer)
      signal?.removeEventListener("abort", stop)
      resolve()
    }
    const stop = () => {
      clearTimeout(timer)
      reject(signal!.reason)
    }
    // eslint-disable-next-line local/timer-in-view -- ZKM-1625
    const timer = setTimeout(done, ms)
    if (signal?.aborted) stop()
    else signal?.addEventListener("abort", stop, { once: true })
  })
}

export function watchForFeature(
  routed: () => Promise<boolean>,
  onRoute: () => void,
  pace: Pick<Pace, "every">,
  intervalMs = FREEZE_POLL_MS,
): () => void {
  let stopped = false
  let reading = false
  const poll = async () => {
    if (reading) return
    reading = true
    try {
      if ((await bestEffort("config.unread", routed())) && !stopped) onRoute()
    } finally {
      reading = false
    }
  }
  // eslint-disable-next-line local/timer-in-view -- ZKM-1625
  const id = pace.every(intervalMs, poll)
  return () => {
    stopped = true
    id()
  }
}
