/**
 * The Savings figure between reads: the last read value carried to now at the rate, ticking under
 * the cents while the page shows it. Ported from Harry's #2198 (`EARN_ESTIMATE_TICK_MS`,
 * `splitTicking`).
 */
import { useEffect, useState } from "react"
import { projectValueAtomic, type SavingsPosition } from "@obsidion/front-core"
import { pauseWhenHidden } from "../../platform/visibilityScheduler"

/** Tick while funded with a rate: the micro-cent estimate moves, so must the figure. */
export const SAVINGS_ESTIMATE_TICK_MS = 120
export const ESTIMATE_TITLE = "Estimated at today's rate, refreshes with the network"

const ATOMIC_PER_MICRO = 10n ** 12n

/** A value split into the two-decimal figure and the four digits that tick beneath it; floored. */
export function splitTicking(atomic: bigint): { whole: string; ticking: string } {
  const micro = atomic > 0n ? atomic / ATOMIC_PER_MICRO : 0n
  const cents = micro / 10_000n
  return {
    whole: `$${(cents / 100n).toLocaleString("en-US")}.${String(cents % 100n).padStart(2, "0")}`,
    ticking: String(micro % 10_000n).padStart(4, "0"),
  }
}

export interface SavingsEstimate {
  /** The value carried to now while ticking, else the last read; unknown without a position. */
  value: bigint | undefined
  /** True while the figure moves: `enabled`, funded, and a rate to carry it at. */
  ticking: boolean
}

/**
 * The Savings value as the screen shows it. It ticks every {@link SAVINGS_ESTIMATE_TICK_MS} while
 * `enabled` and the position is funded with a rate, pauses with the page hidden, and reads plain
 * otherwise.
 */
export function useSavingsEstimate(
  position: SavingsPosition | null,
  enabled: boolean,
): SavingsEstimate {
  const ticking = enabled && position !== null && position.shares > 0n && (position.apy ?? 0) > 0
  const [now, setNow] = useState(Date.now)
  useEffect(() => {
    if (!ticking) return
    setNow(Date.now())
    const id = pauseWhenHidden.setInterval(() => setNow(Date.now()), SAVINGS_ESTIMATE_TICK_MS)
    return () => pauseWhenHidden.clearInterval(id)
  }, [ticking])
  if (!position) return { value: undefined, ticking: false }
  return {
    value: ticking
      ? projectValueAtomic(position.value, position.readAt, now, position.apy!)
      : position.value,
    ticking,
  }
}
