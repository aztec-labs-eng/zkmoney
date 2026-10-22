import { useEffect, useMemo, useState } from "react"
import { RequestStorage, type ContactActivitySources } from "@obsidion/front-core"
import { useActivityRows } from "../../platform/storage/activity"
import { getSipaDepositGateway } from "../deposit/sipaGateway"
import { getWithdrawalStore } from "../withdraw/withdrawGateway"

/** Compose the account-scoped web sources without polling or starting network activity. */
export function useContactActivity(enabled: boolean): ContactActivitySources {
  const transactions = useActivityRows()
  const [sources, setSources] = useState<Omit<ContactActivitySources, "transactions">>({})
  useEffect(() => {
    if (!enabled) return
    let active = true
    let revision = 0
    const requests = RequestStorage.get()
    const deposits = getSipaDepositGateway()
    const withdrawals = getWithdrawalStore()
    const rebuild = async () => {
      const current = ++revision
      const [requestRows] = await Promise.all([
        requests.list().catch(() => []),
        withdrawals.load().catch(() => {}),
      ])
      if (!active || current !== revision) return
      setSources({
        requests: requestRows,
        sipaDeposits: deposits.records(),
        withdrawals: withdrawals.list(),
      })
    }
    const update = () => {
      void rebuild()
    }
    const offRequests = requests.subscribe(update)
    const offDeposits = deposits.subscribe(update)
    const offWithdrawals = withdrawals.onListChanged(update)
    update()
    return () => {
      active = false
      offRequests()
      offDeposits()
      offWithdrawals()
    }
  }, [enabled])
  return useMemo(
    () => (sources.requests ? { ...sources, transactions } : {}),
    [sources, transactions],
  )
}
