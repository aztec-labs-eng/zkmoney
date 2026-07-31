import { useEffect, useMemo, useState } from "react"
import { ActivityListRow, Card, TopNavBar } from "@obsidion/web-ds"
import {
  ActivityFeed,
  isWithdrawalDelayed,
  SIPADepositStore,
  type ActivityItem,
  type SIPADepositRecord,
  type WithdrawalRecord,
} from "@obsidion/front-core"
import { useWithdrawals } from "../../features/withdraw/useWithdrawals"
import { getWithdrawalStore } from "../../features/withdraw/withdrawGateway"
import { WebStorageAdapter } from "../../platform/storage/WebStorageAdapter"

/** One feed instance per page load, unioning SIPA deposits + withdrawals. */
function getActivityFeed(): ActivityFeed {
  return ActivityFeed.get(SIPADepositStore.get(new WebStorageAdapter()), getWithdrawalStore())
}

function shortAddress(address: string): string {
  return `${address.slice(0, 6)}…${address.slice(-4)}`
}

function formatTimestamp(ms: number): string {
  return new Date(ms).toLocaleString(undefined, {
    month: "short",
    day: "numeric",
    hour: "2-digit",
    minute: "2-digit",
  })
}

const WITHDRAWAL_PHASE_LABEL: Record<WithdrawalRecord["phase"], string | undefined> = {
  submitting: "Pending",
  l2_mined: "Finalizing",
  awaiting_proven: "Finalizing",
  finalizing_l1: "Finalizing",
  done: undefined,
  failed: "Failed",
}

function WithdrawalRow({
  record,
  onCheckAgain,
}: {
  record: WithdrawalRecord
  onCheckAgain: (l2TxHash: string) => void
}) {
  const delayed = isWithdrawalDelayed(record)
  const statusLabel = delayed ? "Pending" : WITHDRAWAL_PHASE_LABEL[record.phase]
  return (
    <ActivityListRow
      counterparty={record.recipientAlias ?? shortAddress(record.recipient)}
      counterpartyBadge="Withdrawal"
      timestamp={
        delayed ? "Taking longer than usual" : formatTimestamp(record.endTime ?? record.startTime)
      }
      amount={`-${record.amount} ${record.tokenSymbol}`}
      statusLabel={statusLabel}
      avatarIcon="wallet"
      actions={
        delayed && record.l2TxHash
          ? [{ title: "Check again", onClick: () => onCheckAgain(record.l2TxHash!) }]
          : []
      }
    />
  )
}

function DepositRow({ record }: { record: SIPADepositRecord }) {
  const pending = record.phase !== "claimed"
  return (
    <ActivityListRow
      counterparty="Deposit"
      timestamp={formatTimestamp(record.endTime ?? record.startTime)}
      amount={`+${record.amount} ${record.tokenSymbol}`}
      statusLabel={pending ? "Pending" : undefined}
      avatarIcon="arrow-down-circle"
    />
  )
}

/**
 * Activity tab — the bridge feed (SIPA deposits + L2→L1 withdrawals), newest
 * first. Mounting also arms the withdrawal chain watcher via useWithdrawals,
 * so in-flight records left by a closed tab resume advancing here.
 */
export function ActivityScreen() {
  const { checkAgain } = useWithdrawals()
  const feed = useMemo(getActivityFeed, [])
  const [items, setItems] = useState<ActivityItem[]>(() => feed.list())

  useEffect(() => feed.onChanged(setItems), [feed])

  return (
    <>
      <TopNavBar title="Activity" />
      <section style={{ marginTop: 20, display: "flex", flexDirection: "column", gap: 10 }}>
        {items.length === 0 && (
          <Card>
            <div
              style={{ textAlign: "center", padding: "18px 8px", color: "var(--text-secondary)" }}
            >
              Nothing here yet. Transactions will show up as soon as you make your first one.
            </div>
          </Card>
        )}
        {items.map((item) => {
          if (item.kind === "bridge.withdrawal") {
            return (
              <WithdrawalRow
                key={item.record.localId}
                record={item.record}
                onCheckAgain={(hash) => void checkAgain(hash)}
              />
            )
          }
          if (item.kind === "bridge.sipaDeposit") {
            return <DepositRow key={item.record.sipaAddress} record={item.record} />
          }
          return null
        })}
      </section>
    </>
  )
}
