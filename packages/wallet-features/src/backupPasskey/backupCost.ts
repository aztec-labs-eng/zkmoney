import { DEFAULT_DECIMALS } from "@obsidion/core/constants"
import type { BackupFundingSplit } from "@obsidion/front-core/headless"
import { toCents } from "../format"

export interface AddCost {
  fee: bigint
  hold: bigint
  total: bigint
}

export function addCost({ sent, credited }: BackupFundingSplit): AddCost {
  const hold = toCents(credited, DEFAULT_DECIMALS, false)
  const total = toCents(hold > 0n ? sent : sent - credited, DEFAULT_DECIMALS, true)
  return { fee: total - hold, hold, total }
}

export function feeSplit(fee: bigint, steady: bigint): [rest: bigint, steady: bigint] {
  const part = toCents(steady, DEFAULT_DECIMALS, true)
  return [fee - part, part]
}
