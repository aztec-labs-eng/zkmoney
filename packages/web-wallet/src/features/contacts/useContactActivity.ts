import { useEffect, useMemo, useState } from "react"
import {
  RequestStorage,
  TransactionStorage,
  usePaymentRequestRecords,
  useTransactionRecords,
  type SIPADepositRecord,
  type WithdrawalRecord,
} from "@obsidion/front-core"
import { webStorage } from "../../platform/storage/WebStorageAdapter"
import { getSipaDepositGateway } from "../deposit/sipaGateway"
import { getWithdrawalStore } from "../withdraw/withdrawGateway"
import type { ContactChatSources } from "./contactChat"

const EMPTY_BRIDGE: { sipaDeposits: SIPADepositRecord[]; withdrawals: WithdrawalRecord[] } = {
  sipaDeposits: [],
  withdrawals: [],
}

/** Compose live account history without polling or rereading unrelated sources. */
export function useContactActivity(enabled: boolean): ContactChatSources {
  const { records: transactions } = useTransactionRecords(
    useMemo(() => (enabled ? TransactionStorage.get(webStorage) : undefined), [enabled]),
  )
  const { records: requests } = usePaymentRequestRecords(
    useMemo(() => (enabled ? RequestStorage.get() : undefined), [enabled]),
  )
  const [bridge, setBridge] = useState<{
    sipaDeposits: SIPADepositRecord[]
    withdrawals: WithdrawalRecord[]
  }>(EMPTY_BRIDGE)
  useEffect(() => {
    if (!enabled) {
      setBridge(EMPTY_BRIDGE)
      return
    }
    let active = true
    const deposits = getSipaDepositGateway()
    const withdrawals = getWithdrawalStore()
    const update = () => {
      if (active) setBridge({ sipaDeposits: deposits.records(), withdrawals: withdrawals.list() })
    }
    const offDeposits = deposits.subscribe(update)
    const offWithdrawals = withdrawals.onListChanged(update)
    update()
    void withdrawals
      .load()
      .catch(() => {})
      .then(update)
    return () => {
      active = false
      offDeposits()
      offWithdrawals()
    }
  }, [enabled])
  return useMemo(
    () =>
      enabled ? { transactions: transactions ?? [], requests: requests ?? [], ...bridge } : {},
    [enabled, transactions, requests, bridge],
  )
}
