import { bestEffort } from "@obsidion/core/errors"
import type { BurnDurations } from "./burnDurations"
import type { BurnLanding } from "../../core/services/bridge/withdrawalSpeedup"

export const DEFAULT_BURN_LANDING: BurnLanding = { expected: 180, earliest: 60, latest: 600 }

export async function recordBurnDuration(durations: BurnDurations, ms: number) {
  if (!Number.isFinite(ms) || ms <= 0) return
  await bestEffort("unknown", durations.add(ms / 1000))
}

export async function burnLanding(durations: BurnDurations): Promise<BurnLanding> {
  const seconds = [...((await bestEffort("unknown", durations.samples())) ?? [])].sort(
    (a, b) => a - b,
  )
  if (seconds.length === 0) return DEFAULT_BURN_LANDING
  const median = seconds[seconds.length >> 1]!
  return {
    expected: median,
    earliest: seconds[0]!,
    latest: seconds[seconds.length - 1]! * 1.5,
  }
}
