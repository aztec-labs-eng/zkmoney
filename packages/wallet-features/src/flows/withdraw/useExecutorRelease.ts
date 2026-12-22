import { UNREAD, type WithdrawalRecord } from "@obsidion/front-core/headless"
import { useStore } from "@obsidion/front-core/react"
import { executorReleaseState, type ExecutorRelease, type ExecutorReleases } from "./swapRecovery"

export function useExecutorRelease(
  session: { executorRelease: ExecutorReleases },
  record: WithdrawalRecord | undefined,
): ExecutorRelease | undefined {
  const open = record?.phase === "finalizing_l1" ? record : undefined
  const check = useStore(open ? session.executorRelease(open) : UNREAD)
  return record && executorReleaseState(record, check)
}
