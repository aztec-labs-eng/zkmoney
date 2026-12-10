import { useState } from "react"
import {
  UNREAD,
  WalletError,
  type Page,
  type WithdrawalRecord,
} from "@obsidion/front-core/headless"
import { useStore } from "@obsidion/front-core/react"
import { executorReleaseRuns, type ReleaseServices } from "./swapRecovery"
import type { WithdrawSession } from "./withdrawGateway"

/** Whether a stuck release on the `MultiStepExecutor` runs its route: `unknown` when the check failed. */
export type ExecutorRelease = "checking" | "runs" | "reverts" | "unknown"

/**
 * The simulation of `record`'s committed release, read once per sheet: a release that reverts
 * leaves recovery as the only exit. Undefined without a record.
 */
export function useExecutorRelease(
  session: WithdrawSession & { page: Pick<Page, "query"> },
  record: WithdrawalRecord | undefined,
): ExecutorRelease | undefined {
  const [runs] = useState(() => {
    const { wallet, account, withdrawals, page } = session
    const load = async (localId: string, services: ReleaseServices) => {
      const stored = await withdrawals.get(localId)
      if (!stored) throw new WalletError("withdraw.detailsUnstored", localId)
      return await executorReleaseRuns(stored, page.chain, services)
    }
    // A visitor's session has no account: its burns kept their finalization request.
    if (!account) {
      const needs = { wallet }
      return page.query<[string], boolean, typeof needs>("executorReleaseRuns", {
        needs,
        load: (localId, _signal, services) => load(localId, services),
      })
    }
    const needs = { wallet, account }
    return page.query<[string], boolean, typeof needs>("executorReleaseRuns", {
      needs,
      load: (localId, _signal, services) => load(localId, services),
    })
  })
  const state = useStore(record ? runs(record.localId) : UNREAD, (s) =>
    s.status === "ready"
      ? s.value
        ? ("runs" as const)
        : ("reverts" as const)
      : s.status === "failed"
      ? ("unknown" as const)
      : ("checking" as const),
  )
  return record ? state : undefined
}
