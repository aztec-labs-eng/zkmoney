import { useEffect, useState } from "react"
import type { DevOverrides } from "../campaign/devHarness"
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

/**
 * Fake liveness for the values the specs call "live". A real implementation subscribes to the
 * queue service (ULT-453); this only moves the numbers so the UI can be seen updating.
 */
const TICK_MS = 8000

export function useQueueStatus(): QueueStatus {
  const [status, setStatus] = useState<QueueStatus>(MOCK_QUEUE_STATUS)
  useEffect(() => {
    const id = window.setInterval(() => {
      setStatus((current) => ({
        position: Math.max(1, current.position - 3),
        spotsGainedToday: current.spotsGainedToday + 3,
        estimatedWaitDays: current.estimatedWaitDays,
      }))
    }, TICK_MS)
    return () => window.clearInterval(id)
  }, [])
  return status
}

/**
 * Rolling 24-hour join count. Because the window slides, the figure can fall as old joins age
 * out as well as rise — unlike a daily snapshot, which would only ever step up.
 */
export function useWaitlistStats(): WaitlistStats {
  const [stats, setStats] = useState<WaitlistStats>(MOCK_WAITLIST_STATS)
  useEffect(() => {
    const id = window.setInterval(() => {
      setStats((current) => ({
        joinedLast24h: Math.max(1, current.joinedLast24h + Math.round(Math.random() * 6) - 2),
      }))
    }, TICK_MS)
    return () => window.clearInterval(id)
  }, [])
  return stats
}

function delay(ms: number): Promise<void> {
  return new Promise((resolve) => window.setTimeout(resolve, ms))
}

/** Role lookup for `address`, honouring a `?lookup=` override. */
export async function fetchRoleLookup(
  address: string,
  dev: DevOverrides,
): Promise<RoleLookupResult> {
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

/**
 * The signature attempt. Claim status is only knowable here, since it comes from a nullifier
 * check against the signature — no lookup can surface it earlier.
 *
 * `address` is empty on the connect-wallet path, where the address comes from the wallet.
 */
export async function submitSignature(address: string, dev: DevOverrides): Promise<SignOutcome> {
  await delay(MOCK_LATENCY_MS.signing)
  if (dev.sign) return dev.sign
  return isAddressClaimed(address) ? "alreadyClaimed" : "verified"
}
