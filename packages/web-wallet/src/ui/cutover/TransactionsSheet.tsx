import { EmptyState, RowGroup } from "@obsidion/web-ds"
import type { ReactNode } from "react"
import { ActivityListSkeleton } from "../parts/Skeletons"
import { transactionsCopy as copy } from "@obsidion/wallet-features/cutover/cutoverCopy"
import { Badge, CutoverSheet, Lead, SheetTitle } from "./parts"

export interface TransactionGroup {
  label: string
  rows: ReactNode[]
}

export function TransactionsSheet({
  groups,
  hydrated,
  end,
  onClose,
  children,
}: {
  groups: TransactionGroup[]
  hydrated: boolean
  end?: ReactNode
  onClose: () => void
  children?: ReactNode
}) {
  return (
    <>
      <CutoverSheet
        label={copy.title}
        className="ww-cutover-sheet--transactions"
        testId="cutover-transactions"
        onClose={onClose}
      >
        <Badge icon="history-clock" />
        <SheetTitle>{copy.title}</SheetTitle>
        <Lead>{copy.body}</Lead>
        <div className="ww-cutover__txns">
          {!hydrated && <ActivityListSkeleton rows={4} />}
          {hydrated && groups.length === 0 && <EmptyState body={copy.empty} />}
          {hydrated &&
            groups.map((group) => (
              <div key={group.label} className="ww-cutover__txns-day">
                <span>{group.label}</span>
                <RowGroup>{group.rows}</RowGroup>
              </div>
            ))}
          {hydrated && end}
        </div>
      </CutoverSheet>
      {children}
    </>
  )
}
