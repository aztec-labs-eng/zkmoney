import { DEFAULT_DECIMALS } from "@obsidion/core/constants"
import type { BackupFundingSplit } from "@obsidion/front-core"
import { toCents } from "../../ui/format"

/** What the add takes from the balance, in whole cents. */
export interface AddCost {
  fee: bigint
  /** Comes back once the backup is active. */
  hold: bigint
  total: bigint
}

/**
 * The add's figures in whole cents, each rounded once: the total up, so paying or depositing it is
 * always enough, and the hold down, so it never promises more back. The fee is what is left, so
 * the three add up.
 */
export function addCost({ sent, credited }: BackupFundingSplit): AddCost {
  const total = toCents(sent, DEFAULT_DECIMALS, true)
  const hold = toCents(credited, DEFAULT_DECIMALS, false)
  return { fee: total - hold, hold, total }
}

/**
 * A fee's parts in whole cents that add up to `fee`, the fee in cents: each part rounded up but the
 * first, which takes what is left.
 */
export function feeParts(fee: bigint, parts: readonly bigint[]): bigint[] {
  const rounded = parts.slice(1).map((part) => toCents(part, DEFAULT_DECIMALS, true))
  return [fee - rounded.reduce((sum, part) => sum + part, 0n), ...rounded]
}
