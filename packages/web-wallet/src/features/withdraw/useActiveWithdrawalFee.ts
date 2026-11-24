import { UNREAD } from "@obsidion/front-core"
import { useSession, useStore } from "@obsidion/front-core/react"

/** The active deployment's withdrawal fee for a render; undefined until it lands, or while `enabled` is false. */
export function useActiveWithdrawalFee(enabled = true): bigint | undefined {
  const { chain } = useSession().page
  const state = useStore(enabled ? chain.activeWithdrawalExecutor : UNREAD)
  return state.status === "ready" ? state.value.fee : undefined
}
