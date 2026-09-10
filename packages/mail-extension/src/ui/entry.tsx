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
import type { JournalEntry } from "../background/journal"
import { proofLine, watchQueue } from "../prove/queue/watch"
import type { ProofJob } from "../prove/queue/store"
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

/**
 * What was read from each message this session.
 *
 * In memory in the service worker and never the message itself, so closing the browser ends it.
 * Downloading is a deliberate act because the extracted state carries an account number.
 */
function Journal({
  entries,
  onReload,
  onClear,
}: {
  entries: JournalEntry[]
  onReload: () => void
  onClear: () => void
}) {
  if (entries.length === 0) return <p className="mx-empty">No invoices read yet.</p>

  const download = () => {
    const blob = new Blob([JSON.stringify(entries, null, 2)], { type: "application/json" })
    const url = URL.createObjectURL(blob)
    const a = document.createElement("a")
    a.href = url
    a.download = `invoices-${new Date().toISOString().replace(/[:.]/g, "-")}.json`
    a.click()
    setTimeout(() => URL.revokeObjectURL(url), 10_000)
  }

  return (
    <>
      <div className="mx-journal__actions">
        <button type="button" onClick={download}>
          Download {entries.length} read{entries.length === 1 ? "" : "s"}
        </button>
        <button
          type="button"
          onClick={() => void navigator.clipboard.writeText(JSON.stringify(entries, null, 2))}
        >
          Copy
        </button>
        <button type="button" onClick={onReload}>
          Refresh
        </button>
        <button type="button" onClick={onClear}>
          Clear
        </button>
      </div>
      {entries.map((entry) => (
        <details key={`${entry.id}-${entry.at}`} className="mx-journal">
          <summary>
            {entry.amount ? `${entry.amount.currency} ${entry.amount.value}` : entry.outcome}
            {" \u00b7 "}
            {entry.payee?.name ?? entry.payeeDomain ?? entry.id}
          </summary>
          <pre className="mx-journal__log">{[...entry.log, ...entry.parse].join("\n")}</pre>
        </details>
      ))}
    </>
  )
}

/**
 * What the prover is doing, for a reader who is not on a payment page.
 *
 * Nothing here starts a proof. Reading an invoice does, in the Gmail tab, and the run then outlives
 * both that tab and this popup, so the queue in `chrome.storage.local` is the only place either can
 * be seen from.
 */
function Proving({ jobs, entries }: { jobs: ProofJob[]; entries: JournalEntry[] }) {
  if (jobs.length === 0) return null
  const running = jobs.filter((job) => job.status === "queued" || job.status === "running").length
  const named = new Map(entries.map((entry) => [entry.id, entry]))

  return (
    <section className="mx-section" aria-labelledby="proving">
      <h2 className="mx-section__title" id="proving">
        Proving
      </h2>
      <p className="mx-section__lead">
        {running === 0
          ? "All done, in this browser. Nothing left it."
          : `${running} of ${jobs.length} running. They finish with this shut.`}
      </p>
      <ul className="mx-proofs">
        {[...jobs].reverse().map((job) => (
          <li className="mx-proof" key={job.id} data-state={job.status}>
            <span className="mx-proof__payee">{label(named.get(job.id), job)}</span>
            <span className="mx-proof__line">{proofLine(job)}</span>
          </li>
        ))}
      </ul>
    </section>
  )
}

/** The invoice, as the reader would recognise it. Falls back to the message id, which is all the
 *  queue itself holds. */
function label(entry: JournalEntry | undefined, job: ProofJob): string {
  const amount = entry?.amount ? `${entry.amount.currency} ${entry.amount.value}` : null
  const who = entry?.payee?.name ?? entry?.payeeDomain ?? job.id
  return [who, amount].filter(Boolean).join(" \u00b7 ")
}

function Status() {
  const [status, setStatus] = useState<SessionStatus | null>(null)
  const [error, setError] = useState<string | null>(null)
  // The journal is what names an invoice, and the queue holds only message ids, so both live here.
  const [entries, setEntries] = useState<JournalEntry[]>([])
  const [jobs, setJobs] = useState<ProofJob[]>([])
  const loadJournal = () => void request({ type: "SESSION_LOG" }).then(setEntries)

  useEffect(() => {
    request({ type: "SESSION_STATUS" })
      .then(setStatus)
      .catch((e: unknown) => setError(e instanceof Error ? e.message : String(e)))
    loadJournal()
    // Re-read on a new job rather than on every report: a running proof rewrites its record once a
    // second, and none of those rewrites can name an invoice the last one could not.
    let seen = ""
    return watchQueue((queue) => {
      setJobs(queue)
      const ids = queue.map((job) => job.id).join()
      if (ids === seen) return
      seen = ids
      loadJournal()
    })
  }, [])

  return (
    <div className="mx-digest">
      <header className="mx-header">
        <p className="mx-header__brand">zk.money</p>
        <h1 className="mx-header__title">Invoices</h1>
        <p className="mx-header__sub">
          Open an invoice in Gmail. The card checks the signature and starts the proof.
        </p>
      </header>

      <div className="mx-sections">
        {error && <p className="mx-line mx-line--danger">{error}</p>}

        {status && !status.ready && (
          <p className="mx-line mx-line--warn">
            {EXPLAIN[status.failure ?? ""] ?? status.detail ?? "Cannot read the Gmail tab."}
          </p>
        )}

        {status?.ready && (
          <p className="mx-line mx-line--ok">
            Reading {status.messages === 1 ? "1 message" : `${status.messages} messages`} in the
            open tab. No scan, no OAuth.
          </p>
        )}

        <Proving jobs={jobs} entries={entries} />

        <section className="mx-section" aria-labelledby="read">
          <h2 className="mx-section__title" id="read">
            Read this session
          </h2>
          <Journal
            entries={entries}
            onReload={loadJournal}
            onClear={() => void request({ type: "SESSION_LOG_CLEAR" }).then(() => setEntries([]))}
          />
        </section>
      </div>
    </div>
  )
}

const container = document.getElementById("digest-root")
if (container) {
  createRoot(container).render(
    <StrictMode>{import.meta.env.DEV ? <Preview /> : <Status />}</StrictMode>,
  )
}
