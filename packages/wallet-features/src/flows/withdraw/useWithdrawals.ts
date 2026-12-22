import { useCallback } from "react"
import { useStore } from "@obsidion/front-core/react"
import type { Session, WithdrawalRecord } from "@obsidion/front-core/headless"

export interface WithdrawalsState {
  records: readonly WithdrawalRecord[]
  hydrated: boolean
  checkAgain: (l2TxHash: string) => Promise<void>
}

export function useWithdrawals(
  session: Pick<Session, "withdrawals" | "wake" | "tasks">,
): WithdrawalsState {
  const { records, hydrated } = useStore(session.withdrawals.list)

  const checkAgain = useCallback(() => session.wake(session.tasks.withdrawalTracker), [session])

  return { records, hydrated, checkAgain }
}
