import { UNREAD, useStore } from "@obsidion/front-core"
import { useSession } from "../../session/session"

/** The active deployment's executor fee for a render; undefined until it lands, or while `enabled` is false. */
export function useActiveWithdrawalFee(enabled = true): bigint | undefined {
  const { chain } = useSession().page
  const state = useStore(enabled ? chain.activeWithdrawalExecutor : UNREAD)
  return state.status === "ready" ? state.value.fee : undefined
}
