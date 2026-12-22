import type { QueryState } from "@obsidion/front-core/headless"

export const VOUCHER_ANSWER_MS = 12_000

export function voucherAnswer(state: QueryState<number>, eligible: boolean) {
  const read = state.refreshing ? undefined : state
  const failed = read?.status === "failed" || read?.error !== undefined
  return {
    uses: eligible ? (read?.status === "ready" && !failed ? read.value : undefined) : 0,
    failed: eligible && failed,
  }
}
