/** When a relay request can no longer run, for every flow that asks again. */
import type { TrackedRelay } from "@obsidion/core/types"
import type { PublicClient } from "viem"

/** How long past its deadline a request still counts as live: a read of L1 may lag its head. */
export const RELAY_EXPIRY_MARGIN_MS = 10 * 60_000

/** Whether no relayer can run `relay` at `now`, in ms. */
export function relayExpired(relay: Pick<TrackedRelay, "deadline">, now: number): boolean {
  return now > relay.deadline * 1000 + RELAY_EXPIRY_MARGIN_MS
}

/**
 * The time to judge `relays` at, in ms: L1's once one of them expired by `now`, the device's, else
 * `now`. The device's clock only says when to look and L1's decides, so a device that runs ahead
 * never asks again for a request that is live.
 */
export async function relayClock(
  l1: Pick<PublicClient, "getBlock">,
  relays: readonly Pick<TrackedRelay, "deadline">[],
  now: number,
): Promise<number> {
  if (!relays.some((relay) => relayExpired(relay, now))) return now
  return Number((await l1.getBlock()).timestamp) * 1000
}

/** Whether L1 no longer runs `relay`, asked at `now`, the device's time in ms. */
export async function relayEnded(
  l1: Pick<PublicClient, "getBlock">,
  relay: Pick<TrackedRelay, "deadline">,
  now: number,
): Promise<boolean> {
  return relayExpired(relay, await relayClock(l1, [relay], now))
}
