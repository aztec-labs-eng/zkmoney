import { DetailRows, StatusPill, type DetailRow } from "@obsidion/web-ds"
import type { TransactionRow } from "@obsidion/sdk/card"
import copy from "@obsidion/wallet-features/card/card.copy"
import { formatCents, maskedCard } from "@obsidion/wallet-features/card/cardFormat"
import { declineWords, signedAmount } from "@obsidion/wallet-features/card/cardSelectors"
import { Modal } from "../../parts/Modal"
import { SheetHeader } from "../../parts/SheetHeader/SheetHeader"
import own from "./TransactionSheet.copy"

/** One transaction: merchant, amount, status, and the extras the provider sends. */
export function TransactionSheet({
  row,
  last4,
  onClose,
}: {
  row: TransactionRow
  last4: string
  onClose: () => void
}) {
  const place = [row.merchant.city, row.merchant.country].filter(Boolean).join(", ")
  const reason = declineWords(row)
  const rows: DetailRow[] = [
    { label: copy.txn.date, value: new Date(row.authorizedAt * 1000).toLocaleString() },
    { label: copy.txn.category, value: row.merchant.category },
    ...(place ? [{ label: copy.txn.location, value: place }] : []),
    ...(row.localAmount
      ? [{ label: copy.txn.local, value: `${row.localAmount} ${row.localCurrency ?? ""}`.trim() }]
      : []),
    ...(row.fxFee !== undefined ? [{ label: copy.txn.fx, value: formatCents(row.fxFee) }] : []),
    ...(reason ? [{ label: copy.txn.reason, value: reason }] : []),
    { label: own.card, value: maskedCard(last4) },
  ]
  return (
    <Modal title={row.merchant.name} onClose={onClose}>
      <SheetHeader title={row.merchant.name} onClose={onClose} />
      <p>{signedAmount(row)}</p>
      <StatusPill label={copy.status[row.status]} />
      <DetailRows rows={rows} />
    </Modal>
  )
}
