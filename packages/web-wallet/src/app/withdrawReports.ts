/** The analytics a session owes from its withdrawals: the withdraw funnel and link claims. */
import type { OwedClaims, WithdrawFunnel, Withdrawals } from "@obsidion/front-core"
import { reportPaylinkClaims } from "../features/paylink/paylinkClaimReport"
import { reportWithdrawFunnel } from "../features/withdraw/withdrawFunnel"

/**
 * Reports both each time the withdrawals change, once they are read: before that, an expired claim
 * whose burn mined would be dropped unsent. Each report fires an event once, on durable state, so a
 * report again finds nothing new. An L1 leg that completed while the wallet was closed is reported
 * from the record's own timestamps. Returns the stop.
 */
export function watchWithdrawReports({
  withdrawals,
  funnel,
  claims,
}: {
  withdrawals: Pick<Withdrawals, "list">
  funnel: WithdrawFunnel
  claims: OwedClaims
}): () => void {
  const report = () => {
    const { records, hydrated } = withdrawals.list.get()
    if (!hydrated) return
    void reportWithdrawFunnel(records, funnel)
    void reportPaylinkClaims(records, claims)
  }
  const stop = withdrawals.list.subscribe(report)
  report()
  return stop
}
