/**
 * Popup entry.
 *
 * The extension works in the Gmail page, not here: it puts a card on the message you are reading
 * and a Pay button on invoice rows. So the popup is a status panel, not a second surface. It
 * answers one question — can the extension read this tab — and names what is wrong when it cannot.
 *
 * A dev build still renders the digest over fixtures, because that screen has to be workable
 * somewhere and Gmail is not it.
 */
import { StrictMode, useEffect, useMemo, useState } from "react"
import { createRoot } from "react-dom/client"
import { DigestScreen } from "./DigestScreen"
import { PREVIEW_ROWS, previewQuote } from "./fixtures"
import { selectedRows } from "./totals"
import { useDigestSelection } from "./useDigestSelection"
import { request, type SessionStatus } from "../background/messages"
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

/** Each named failure gets its own sentence. "It did not work" is not a status. */
const EXPLAIN: Record<string, string> = {
  "no-gmail-tab": "Open Gmail in a tab and reopen this.",
  "unexpected-account-path": "Open Gmail on a mailbox, not on a settings or compose screen.",
  "no-inbox-key": "Gmail's page has changed shape and the extension cannot read it any more.",
  "not-a-raw-message":
    "Gmail answered with something that is not an email. The session may have expired.",
  "http-error": "Gmail refused the request. Try reloading the Gmail tab.",
  "content-script-unreachable": "Reload the Gmail tab so the extension can attach to it.",
}

function Status() {
  const [status, setStatus] = useState<SessionStatus | null>(null)
  const [error, setError] = useState<string | null>(null)

  useEffect(() => {
    request({ type: "SESSION_STATUS" })
      .then(setStatus)
      .catch((e: unknown) => setError(e instanceof Error ? e.message : String(e)))
  }, [])

  return (
    <div className="mx-digest">
      <header className="mx-header">
        <h1 className="mx-header__title">Invoices by zk.money</h1>
      </header>

      <p className="mx-empty">
        Open an invoice in Gmail. This checks the sender's signature and puts a Pay button on the
        message. Invoice rows in the list get one too.
      </p>

      {error && <p className="mx-empty">{error}</p>}

      {status && !status.ready && (
        <p className="mx-empty">
          {EXPLAIN[status.failure ?? ""] ?? status.detail ?? "Cannot read the Gmail tab."}
        </p>
      )}

      {status?.ready && (
        <p className="mx-empty">
          Reading {status.messages === 1 ? "1 message" : `${status.messages} messages`} in the open
          tab. No mailbox scan, and no OAuth: it borrows the session of the Gmail tab you already
          have open.
        </p>
      )}
    </div>
  )
}

const container = document.getElementById("digest-root")
if (container) {
  createRoot(container).render(
    <StrictMode>{import.meta.env.DEV ? <Preview /> : <Status />}</StrictMode>,
  )
}
