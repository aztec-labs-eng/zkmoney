import type { SipaBroadcast } from "@obsidion/front-core/headless"

export type BroadcastStatus =
  | "published"
  | "waiting"
  | "proving"
  | "unlock"
  | "registration"
  | "moving"
  | "retrying"

const WAITS = { unlock: "unlock", registration: "registration", balanceMove: "moving" } as const

export function broadcastStatus(job: SipaBroadcast, now: number): BroadcastStatus {
  if (job.state === "landed") return "published"
  if (job.state === "proving" || job.state === "sent") return "proving"
  if (job.wait) return WAITS[job.wait]
  if (job.failures > 0 || (job.retryAt ?? 0) > now) return "retrying"
  return "waiting"
}
