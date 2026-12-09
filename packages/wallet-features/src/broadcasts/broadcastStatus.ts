/** Where the broadcast of an address that has not landed stands, as its status line reads it. */
import type { SipaBroadcast } from "@obsidion/front-core/headless"

export type BroadcastStatus =
  | "published"
  | "waiting"
  | "proving"
  | "unlock"
  | "registration"
  | "moving"
  | "retrying"

/** Whether `job` is owed and has not landed: its status line shows. */
export const broadcastOpen = (job: SipaBroadcast | undefined): boolean =>
  !!job && job.state !== "landed"

const WAITS = { unlock: "unlock", registration: "registration", balanceMove: "moving" } as const

/** `job`'s status at `now`, ms epoch. */
export function broadcastStatus(job: SipaBroadcast, now: number): BroadcastStatus {
  if (job.state === "landed") return "published"
  if (job.state === "proving" || job.state === "sent") return "proving"
  if (job.wait) return WAITS[job.wait]
  if (job.failures > 0 || (job.retryAt ?? 0) > now) return "retrying"
  return "waiting"
}
