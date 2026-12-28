import { UNREAD, type QueryEntry, type Session } from "@obsidion/front-core/headless"
import { useStore } from "@obsidion/front-core/react"
import type { WithdrawalExecutor } from "@obsidion/sdk"

/** What the hook reads of the front's page: the terms of a direct burn from its pinned deployment. */
type ExecutorPage = {
  chain: { activeWithdrawalExecutor: QueryEntry<Pick<WithdrawalExecutor, "fee">> }
}

/** The active deployment's withdrawal fee for a render; undefined until it lands, or while `enabled` is false. */
export function useActiveWithdrawalFee(
  { page }: Pick<Session, "page"> & { page: ExecutorPage },
  enabled = true,
): bigint | undefined {
  const { chain } = page
  const state = useStore(enabled ? chain.activeWithdrawalExecutor : UNREAD)
  return state.status === "ready" ? state.value.fee : undefined
}
