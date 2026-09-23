import { useMemo } from "react"
import { SIPADepositStore, useCachedRecords } from "@obsidion/front-core"
import { webStorage } from "../../platform/storage/WebStorageAdapter"
import { registrationRecordForSipa } from "../onboarding/webRegistration"
import { getWithdrawalStore } from "../withdraw/withdrawGateway"
import { pendingRegistrationReturn, type RegistrationReturn } from "./registrationReturn"

/**
 * The registration round trip this wallet is still waiting on, live: the exit's withdrawal record
 * and its SIPA's deposit record, both read from their stores as they change. Only exits to a
 * registration SIPA this wallet's own registration records name count, so another wallet's exit on
 * this device never speaks here. The stores are read, not driven: the withdrawal tracker and the
 * deposit sync are armed by the surfaces that own them.
 */
export function usePendingRegistrationReturn(
  l2Address: string | undefined,
): RegistrationReturn | null {
  const withdrawalStore = useMemo(() => getWithdrawalStore(), [])
  const depositStore = useMemo(() => SIPADepositStore.get(webStorage), [])
  const { records: withdrawals } = useCachedRecords(withdrawalStore)
  const { records: deposits } = useCachedRecords(depositStore)
  return useMemo(() => {
    if (!l2Address) return null
    const mine = withdrawals.filter(
      (w) =>
        registrationRecordForSipa(w.recipient)?.l2Address.toLowerCase() === l2Address.toLowerCase(),
    )
    return pendingRegistrationReturn(mine, (sipa) =>
      deposits.find((d) => d.sipaAddress.toLowerCase() === sipa.toLowerCase()),
    )
  }, [withdrawals, deposits, l2Address])
}
