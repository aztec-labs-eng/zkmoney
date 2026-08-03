import { useEffect, useMemo, useState, type ReactNode } from "react"
import {
  ActivityListRow,
  Card,
  GradientInitialAvatar,
  TopNavBar,
  avatarColors,
} from "@obsidion/web-ds"
import {
  ActivityFeed,
  SIPADepositStore,
  TransactionStorage,
  globalEventEmitter,
  isWithdrawalDelayed,
  useContactsDirectory,
  type ActivityItem,
  type BridgeActivityItem,
  type SIPADepositRecord,
  type Transaction,
  type WithdrawalRecord,
} from "@obsidion/front-core"
import { useWithdrawals } from "../../features/withdraw/useWithdrawals"
import { getWithdrawalStore } from "../../features/withdraw/withdrawGateway"
import { WebStorageAdapter } from "../../platform/storage/WebStorageAdapter"
import { buildActivityRows } from "./activityView"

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

function bridgeItemTime(item: BridgeActivityItem): number {
  return item.record.endTime ?? item.record.startTime
}

/**
 * Activity tab — L2 transactions (contact-enriched) interleaved with the
 * bridge feed (SIPA deposits + L2→L1 withdrawals), newest first. Mounting
 * also arms the withdrawal chain watcher via useWithdrawals, so in-flight
 * records left by a closed tab resume advancing here.
 */
export function ActivityScreen() {
  const directory = useContactsDirectory()
  const { checkAgain } = useWithdrawals()
  const feed = useMemo(getActivityFeed, [])
  const [items, setItems] = useState<ActivityItem[]>(() => feed.list())
  const [transactions, setTransactions] = useState<Transaction[]>([])

  useEffect(() => feed.onChanged(setItems), [feed])

  useEffect(() => {
    const storage = new WebStorageAdapter()
    const load = () =>
      TransactionStorage.get(storage)
        .getTransactions()
        .then(setTransactions)
        .catch(() => setTransactions([]))
    void load()
    const onUpdate = () => void load()
    globalEventEmitter.onTransactionsUpdated(onUpdate)
    return () => globalEventEmitter.offTransactionsUpdated(onUpdate)
  }, [])

  const rows = useMemo(
    () => buildActivityRows(transactions, directory),
    // directory is a fresh object each render; contacts is the state that actually feeds the rows.
    [transactions, directory.contacts],
  )

  const entries: { ts: number; node: ReactNode }[] = [
    ...rows.map((row) => ({
      ts: row.timestampMs,
      node: (
        <ActivityListRow
          key={row.id}
          counterparty={row.counterparty}
          timestamp={row.timestamp}
          amount={row.amount}
          statusLabel={row.statusLabel}
          avatarIcon={row.avatarIcon}
          avatar={
            row.contact ? (
              <GradientInitialAvatar
                name={row.contact.name}
                colors={avatarColors(row.contact.id)}
                size={44}
              />
            ) : undefined
          }
        />
      ),
    })),
    ...items.flatMap((item) => {
      if (item.kind === "bridge.withdrawal") {
        return {
          ts: bridgeItemTime(item),
          node: (
            <WithdrawalRow
              key={item.record.localId}
              record={item.record}
              onCheckAgain={(hash) => void checkAgain(hash)}
            />
          ),
        }
      }
      if (item.kind === "bridge.sipaDeposit") {
        return {
          ts: bridgeItemTime(item),
          node: <DepositRow key={item.record.sipaAddress} record={item.record} />,
        }
      }
      return []
    }),
  ].sort((a, b) => b.ts - a.ts)

  return (
    <>
      <TopNavBar title="Activity" />
      <section style={{ marginTop: 20, display: "flex", flexDirection: "column", gap: 10 }}>
        {entries.map((entry) => entry.node)}
        {entries.length === 0 && (
          <Card>
            <div
              style={{ textAlign: "center", padding: "18px 8px", color: "var(--text-secondary)" }}
            >
              Nothing here yet. Transactions will show up as soon as you make your first one.
            </div>
          </Card>
        )}
      </section>
    </>
  )
}
