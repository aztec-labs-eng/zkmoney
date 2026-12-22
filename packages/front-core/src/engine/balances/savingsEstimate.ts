import { assetUsd } from "../../core/services/holdings/holdingFigures"
import { projectValueAtomic } from "../../core/services/savings/savingsMath"
import {
  savingsTotal,
  selectSavingsEarned,
  type SavingsLine,
  type SavingsPosition,
} from "./savingsLine"

export const SAVINGS_ESTIMATE_TICK_MS = 120

export interface SavingsEstimate {
  value: bigint | undefined
  earned: bigint | undefined
  ticking: boolean
}

const moving = (position: SavingsPosition | null): boolean =>
  !!position && position.shares > 0n && (position.rate ?? 0n) > 0n

export const savingsTicking = (savings: SavingsLine, enabled: boolean): boolean =>
  enabled &&
  savingsTotal(savings) !== undefined &&
  savings.lines.some(({ position }) => moving(position))

export function selectSavingsEstimate(
  savings: SavingsLine,
  enabled: boolean,
  now: number,
): SavingsEstimate {
  const carried = savingsTicking(savings, enabled)
  const usdOf = (position: SavingsPosition) => {
    const read = assetUsd(position.value, position)
    return carried && moving(position)
      ? projectValueAtomic(read, position.readAt, now, position.rate!)
      : read
  }
  return {
    value: savings.hydrated && savings.lines.length === 0 ? 0n : savingsTotal(savings, usdOf),
    earned: selectSavingsEarned(savings, usdOf),
    ticking: carried,
  }
}
