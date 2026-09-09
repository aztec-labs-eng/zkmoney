/**
 * Popup entry.
 *
 * A dev build renders the digest over fixtures so the screen can be worked on. A production build
 * has no data source yet: nothing joins `SCAN_RESULTS` to `InvoiceRow`, and a payment screen showing
 * invented invoices is worse than one showing none, so it says what is missing instead.
 */
import { StrictMode, useMemo } from "react"
import { createRoot } from "react-dom/client"
import { DigestScreen } from "./DigestScreen"
import { PREVIEW_ROWS, previewQuote } from "./fixtures"
import { selectedRows } from "./totals"
import { useDigestSelection } from "./useDigestSelection"
import "./digest.css"

function Preview() {
  const rows = PREVIEW_ROWS
  const { selectedIds, confirmedIds, toggleSelect, toggleConfirm, selectAll } =
    useDigestSelection(rows)
  const quote = useMemo(() => previewQuote(selectedRows(rows, selectedIds)), [rows, selectedIds])

  return (
    <DigestScreen
      rows={rows}
      selectedIds={selectedIds}
      confirmedIds={confirmedIds}
      quote={quote}
      onToggleSelect={toggleSelect}
      onToggleConfirm={toggleConfirm}
      onSelectSafe={selectAll}
      onPay={(ids) => console.log("pay", ids)}
    />
  )
}

function NotWired() {
  return (
    <div className="mx-digest">
      <header className="mx-header">
        <h1 className="mx-header__title">Invoices in your mailbox</h1>
      </header>
      <p className="mx-empty">
        The digest is not connected to a mailbox yet. Scan results still have to be joined into
        invoice rows before anything can be shown here.
      </p>
    </div>
  )
}

const container = document.getElementById("digest-root")
if (container) {
  createRoot(container).render(
    <StrictMode>{import.meta.env.DEV ? <Preview /> : <NotWired />}</StrictMode>,
  )
}
