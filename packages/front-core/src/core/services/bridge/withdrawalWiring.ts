import type { OxideEnvTuple } from "@obsidion/core/types"
import type { Hex } from "viem"

export interface WithdrawalWiring {
  portal: Hex
  l2Token: string
  plainWithdrawalExecutor: Hex
}

export function resolveWithdrawalWiring(tuple: OxideEnvTuple): WithdrawalWiring | null {
  if (!tuple.portal || !tuple.plainWithdrawalExecutor || !tuple.l2Token) {
    return null
  }
  return {
    portal: tuple.portal as Hex,
    l2Token: tuple.l2Token,
    plainWithdrawalExecutor: tuple.plainWithdrawalExecutor as Hex,
  }
}
