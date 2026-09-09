/**
 * The digest: every invoice found in the mailbox, and one action that pays the chosen ones.
 *
 * Payees the user has paid before and payees they have not are kept in separate sections. The new
 * ones sit last, directly above the button, so the invoices that need a decision are the ones in
 * front of the user when they commit.
 */
import type { ReactNode } from "react"
import { InvoiceCard } from "./InvoiceCard"
import { PayPanel } from "./PayPanel"
import { cx, plural } from "./format"
import { partitionByHistory, safeToSelectAll, selectedRows, unconfirmedFirstTime } from "./totals"
import type { DigestScreenProps, InvoiceRow } from "./types"

export function DigestScreen({
  rows,
  selectedIds,
  confirmedIds,
  quote,
  onToggleSelect,
  onToggleConfirm,
  onSelectSafe,
  onPay,
  submitting,
  emptyMessage = "No invoices in your mailbox right now.",
}: DigestScreenProps) {
  const { known, firstTime } = partitionByHistory(rows)
  const selected = selectedRows(rows, selectedIds)
  const blockers = unconfirmedFirstTime(rows, selectedIds, confirmedIds)
  const safe = safeToSelectAll(rows).filter((row) => !selectedIds.has(row.id))

  const cardProps = (row: InvoiceRow) => ({
    row,
    selected: selectedIds.has(row.id),
    confirmed: confirmedIds.has(row.id),
    onToggleSelect,
    onToggleConfirm,
    disabled: submitting,
  })

  return (
    <div className="mx-digest">
      <header className="mx-header">
        <h1 className="mx-header__title">Invoices in your mailbox</h1>
        <p className="mx-header__sub">
          {plural(rows.length, "invoice")} found
          {firstTime.length > 0
            ? `, ${firstTime.length} from a payee you have not paid before`
            : ""}
          .
        </p>
        {onSelectSafe && safe.length > 0 ? (
          <button
            type="button"
            className="mx-header__bulk"
            disabled={submitting}
            onClick={() => onSelectSafe(safe.map((row) => row.id))}
          >
            Select {plural(safe.length, "verified invoice")} from payees you have paid
          </button>
        ) : null}
      </header>

      {rows.length === 0 ? (
        <p className="mx-empty">{emptyMessage}</p>
      ) : (
        <div className="mx-sections">
          {known.length > 0 ? (
            <Section id="known" title="Payees you have paid before">
              {known.map((row) => (
                <InvoiceCard key={row.id} {...cardProps(row)} />
              ))}
            </Section>
          ) : null}

          {firstTime.length > 0 ? (
            <Section
              id="first-time"
              title="New payees"
              tone="new"
              lead="Each needs its own confirmation. A batch payment will not cover them."
            >
              {firstTime.map((row) => (
                <InvoiceCard key={row.id} {...cardProps(row)} />
              ))}
            </Section>
          ) : null}
        </div>
      )}

      <PayPanel
        selected={selected}
        quote={quote}
        blockers={blockers}
        submitting={submitting}
        onPay={() => onPay(selected.map((row) => row.id))}
      />
    </div>
  )
}

function Section({
  id,
  title,
  lead,
  tone,
  children,
}: {
  id: string
  title: string
  lead?: string
  tone?: "new"
  children: ReactNode
}) {
  return (
    <section className={cx("mx-section", tone && `mx-section--${tone}`)} aria-labelledby={id}>
      <h2 className="mx-section__title" id={id}>
        {title}
      </h2>
      {lead ? <p className="mx-section__lead">{lead}</p> : null}
      <ul className="mx-list">{children}</ul>
    </section>
  )
}
