import { useEffect, useMemo, useState } from "react"
import {
  ActivityListRow,
  Card,
  GradientInitialAvatar,
  TopNavBar,
  avatarColors,
} from "@obsidion/web-ds"
import {
  TransactionStorage,
  globalEventEmitter,
  useContactsDirectory,
  type Transaction,
} from "@obsidion/front-core"
import { WebStorageAdapter } from "../../platform/storage/WebStorageAdapter"
import { buildActivityRows } from "./activityView"

/** Activity tab — TransactionStorage rows with saved-contact name/avatar enrichment. */
export function ActivityScreen() {
  const directory = useContactsDirectory()
  const [transactions, setTransactions] = useState<Transaction[]>([])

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

  return (
    <>
      <TopNavBar title="Activity" />
      <section style={{ marginTop: 20, display: "flex", flexDirection: "column", gap: 10 }}>
        {rows.map((row) => (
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
        ))}
        {rows.length === 0 && (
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
