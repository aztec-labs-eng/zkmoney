import type { OxideEnvTuple } from "@obsidion/core/types"
import type { Address } from "viem"
import { getConfig } from "../../config/env"
import { invalidateOxideDeployment, l1PublicClient } from "../../config/oxideTuple"
import { portalContract } from "../token/oxideToken"

/** How often a live portal of another generation is checked for its freeze. */
export const FREEZE_POLL_MS = 30_000

/**
 * Calls `onFrozen` once, when any of `portals` freezes. A freeze is one-shot, so the watch then
 * stops. A failed read is retried at the next poll. Returns the stop function.
 */
export function watchForFreeze(
  tuples: readonly OxideEnvTuple[],
  onFrozen: () => void,
  intervalMs = FREEZE_POLL_MS,
  isFrozen = (tuple: OxideEnvTuple) =>
    portalContract(l1PublicClient(getConfig()), tuple.portal as Address).isFrozen(),
): () => void {
  let stopped = false
  const poll = async () => {
    const frozen = await Promise.all(tuples.map((t) => isFrozen(t).catch(() => false)))
    if (stopped || !frozen.some(Boolean)) return
    stop()
    onFrozen()
  }
  const id = setInterval(() => void poll(), intervalMs)
  const stop = () => {
    stopped = true
    clearInterval(id)
  }
  return stop
}

/**
 * While a frozen source waits for its destination's migration feature: on each poll, drops the
 * cached manifest and calls `onTick`, which probes again and reads the manifest afresh. Returns the
 * stop function; the caller stops it once no source waits.
 */
export function watchForFeature(
  onTick: () => void,
  intervalMs = FREEZE_POLL_MS,
  invalidate = invalidateOxideDeployment,
): () => void {
  const id = setInterval(() => {
    invalidate()
    onTick()
  }, intervalMs)
  return () => clearInterval(id)
}
