import type { QueryState } from "@obsidion/front-core/headless"

/**
 * Deadline for checking withdrawal funding. A timeout is unknown, never an empty voucher.
 */
export const VOUCHER_ANSWER_MS = 12_000

/**
 * A link's voucher read as a page shows it. A read under way, a retry's included, answers nothing
 * yet. A link that can no longer be claimed has no voucher to use.
 */
export function voucherAnswer(state: QueryState<number>, eligible: boolean) {
  const read = state.refreshing ? undefined : state
  const failed = read?.status === "failed" || read?.error !== undefined
  return {
    uses: eligible ? (read?.status === "ready" && !failed ? read.value : undefined) : 0,
    failed: eligible && failed,
  }
}
