import { UNREAD, type QueryEntry, type Session } from "@obsidion/front-core/headless"
import { useStore } from "@obsidion/front-core/react"
import type { WithdrawalExecutor } from "@obsidion/sdk"

type ExecutorPage = { chain: { activeWithdrawalExecutor: QueryEntry<WithdrawalExecutor> } }

export function useActiveWithdrawalFee(
  { page }: Pick<Session, "page"> & { page: ExecutorPage },
  enabled = true,
): bigint | undefined {
  const { chain } = page
  const state = useStore(enabled ? chain.activeWithdrawalExecutor : UNREAD)
  return state.status === "ready" ? state.value.fee : undefined
}
