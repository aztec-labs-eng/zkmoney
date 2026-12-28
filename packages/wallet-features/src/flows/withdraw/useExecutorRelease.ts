import { UNREAD, type WithdrawalRecord } from "@obsidion/front-core/headless"
import { useStore } from "@obsidion/front-core/react"
import { executorReleaseState, type ExecutorRelease, type ExecutorReleases } from "./swapRecovery"

/**
 * The check of `record`'s committed release, read while the sheet is open: a release that reverts
 * leaves recovery as the only exit. Undefined without a record.
 */
export function useExecutorRelease(
  session: { executorRelease: ExecutorReleases },
  record: WithdrawalRecord | undefined,
): ExecutorRelease | undefined {
  // Past `finalizing_l1` there is no release to send, so the enclave signs none.
  const open = record?.phase === "finalizing_l1" ? record : undefined
  const check = useStore(open ? session.executorRelease(open) : UNREAD)
  return record && executorReleaseState(record, check)
}
