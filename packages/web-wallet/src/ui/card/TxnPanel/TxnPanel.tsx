import { DetailRows, MenuList, MenuListRow } from "@obsidion/web-ds"
import { useStore } from "@obsidion/front-core/react"
import type { HistoryItem } from "@obsidion/card/types"
import copy from "@obsidion/wallet-features/card/card.copy"
import { historyRow, historyRows } from "@obsidion/wallet-features/card/cardView"
import type { CardFlow } from "@obsidion/wallet-features/flows/card/cardFlow"
import { usdAtomicFloor } from "@obsidion/wallet-features/format"
import { PanelHeader } from "../CardScreen/PanelHeader"
import styles from "../CardScreen/CardScreen.module.css"

/** All purchases, or one: its details, the decline reason in plain words, and how to dispute it. */
export function TxnPanel({
  flow,
  items,
  decimals,
  now,
  onClose,
}: {
  flow: CardFlow
  items: readonly HistoryItem[]
  decimals: number
  now: number
  onClose: () => void
}) {
  const ui = useStore(flow.state)
  const item = items.find((i) => i.txnId === ui.selectedTxn)
  if (!item) {
    return (
      <div className={styles.stack} data-testid="card-history">
        <PanelHeader title={copy.history.title} onBack={onClose} />
        <MenuList ariaLabel={copy.history.title}>
          {historyRows(items, decimals, now).map((row) => (
            <MenuListRow
              key={row.id}
              icon={row.kind === "refund" ? "arrow-down-line" : "credit-card"}
              title={row.merchant}
              subtitle={`${row.status} · ${row.when}`}
              value={row.amount}
              onClick={() => flow.dispatch({ type: "open", panel: "txn", txn: row.id })}
            />
          ))}
        </MenuList>
      </div>
    )
  }
  const row = historyRow(item, decimals, now)
  const rows = [
    {
      label: copy.history.detail.type,
      value: row.kind === "refund" ? copy.history.detail.refundType : copy.history.detail.sale,
    },
    { label: copy.history.detail.date, value: row.when },
    { label: copy.history.detail.merchantType, value: `${item.mcc} · ${item.category}` },
    ...(item.localAmount && item.currency
      ? [
          {
            label: copy.history.detail.local,
            value: `${usdAtomicFloor(BigInt(item.localAmount), decimals).replace("$", "")} ${
              item.currency
            }`,
          },
        ]
      : []),
    ...(row.why ? [{ label: copy.history.detail.reason, value: row.why }] : []),
  ]
  return (
    <div className={styles.stack} data-testid="card-txn">
      <PanelHeader
        title={row.merchant}
        onBack={() => flow.dispatch({ type: "open", panel: "history" })}
      />
      <h3>
        {row.amount} · {row.status}
      </h3>
      <DetailRows rows={rows} />
      <p className={styles.muted}>{copy.history.reportNote}</p>
    </div>
  )
}
