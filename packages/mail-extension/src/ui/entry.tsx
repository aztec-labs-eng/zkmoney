/**
 * Popup entry.
 *
 * The extension works in the Gmail page, not here: it puts a card on the message you are reading
 * and a Pay button on invoice rows. So the popup is a status panel, not a second surface. It says
 * whether the extension can read this tab, what the prover is doing, and what was read.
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
import { credentialPublicKey } from "../pay/credential"
import { SERVICE_ORIGIN, SERVICE_TENANT } from "../pay/service"
import type { JournalEntry } from "../background/journal"
import { proofLine, watchQueue } from "../prove/queue/watch"
import {
  DEFAULT_PROVER_ORIGIN,
  readProverConfig,
  useServerProver,
  writeProverConfig,
} from "../prove/index"
import { readWalletOrigin, WALLET_ORIGIN, WALLET_ORIGIN_PATTERNS, walletOriginAdmitted, writeWalletOrigin } from "../pay/handoffLink"
import {
  NETWORK_NAMES,
  SANDBOX_NODE_URL,
  describeNetwork,
  readNetwork,
  writeNetwork,
  type NetworkName,
} from "../pay/network"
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

/** Each named failure gets its own line. "It did not work" is not a status. */
const EXPLAIN: Record<string, string> = {
  "no-gmail-tab": "Open Gmail in a tab, then reopen this.",
  "unexpected-account-path": "Open a mailbox in Gmail, not settings or compose.",
  "no-inbox-key": "Gmail's page has changed and cannot be read.",
  "not-a-raw-message": "Gmail's session may have expired. Reload the tab.",
  "http-error": "Gmail refused the request. Reload the tab.",
  "content-script-unreachable": "Reload the Gmail tab.",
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
    <section className="mx-section" aria-labelledby="read">
      <div className="mx-section__head">
        <h2 className="mx-section__title" id="read">
          Read
        </h2>
        {entries.length > 0 ? (
          <div className="mx-journal__actions">
            <button type="button" onClick={download}>
              Download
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
        ) : null}
      </div>
      {entries.length === 0 ? (
        <p className="mx-empty">Open an invoice in Gmail to check it.</p>
      ) : (
        entries.map((entry) => (
          <details key={`${entry.id}-${entry.at}`} className="mx-journal">
            <summary>
              {entry.amount ? `${entry.amount.currency} ${entry.amount.value}` : entry.outcome}
              {" · "}
              {entry.payee?.name ?? entry.payeeDomain ?? entry.id}
            </summary>
            <pre className="mx-journal__log">{[...entry.log, ...entry.parse].join("\n")}</pre>
          </details>
        ))
      )}
    </section>
  )
}

/**
 * Where the next proof runs. On, the message goes to the proving service; off, the browser proves
 * it. A proof already under way keeps the prover it started on.
 */
function ProverSetting() {
  const [remote, setRemote] = useState<boolean | null>(null)
  // No setting means the queue finds a proving service when one answers, and proves here otherwise.
  const [saved, setSaved] = useState(false)
  const [host, setHost] = useState(new URL(DEFAULT_PROVER_ORIGIN).host)
  const [error, setError] = useState<string | null>(null)

  useEffect(() => {
    void readProverConfig().then((config) => {
      setRemote(config?.where === "remote")
      setSaved(config !== null)
      if (config?.baseUrl) setHost(new URL(config.baseUrl).host)
    })
  }, [])

  const change = (on: boolean) => {
    setRemote(on)
    setError(null)
    const write = on
      ? useServerProver((question) => window.prompt(question, ""))
      : writeProverConfig({ where: "local" })
    write
      .then(() => readProverConfig())
      .then((config) => {
        setSaved(true)
        if (config?.baseUrl) setHost(new URL(config.baseUrl).host)
      })
      .catch((e: unknown) => {
        setRemote(!on)
        setError(e instanceof Error ? e.message : String(e))
      })
  }

  if (remote === null) return null
  return (
    <section className="mx-section" aria-labelledby="prover">
      <label className="mx-toggle">
        <input type="checkbox" checked={remote} onChange={(e) => change(e.target.checked)} />
        <span className="mx-toggle__text">
          <span className="mx-section__title" id="prover">
            Prove on the server
          </span>
          <span className="mx-toggle__meta">
            {remote
              ? `Proofs go to ${host}`
              : saved
              ? "Proofs are made in this browser"
              : "Automatic, a proving service if one answers"}
          </span>
        </span>
      </label>
      {error && <p className="mx-line mx-line--danger">{error}</p>}
    </section>
  )
}

/**
 * Which wallet a payment opens in. The build names one; this points the pay page elsewhere, such as
 * a wallet served locally. A wallet can only answer the extension from an origin the build admits.
 */
function WalletSetting() {
  const [origin, setOrigin] = useState<string | null>(null)
  const [draft, setDraft] = useState("")
  const [error, setError] = useState<string | null>(null)

  useEffect(() => {
    void readWalletOrigin().then((current) => {
      setOrigin(current)
      setDraft(current)
    })
  }, [])

  const save = (value: string | null) => {
    setError(null)
    writeWalletOrigin(value)
      .then(() => readWalletOrigin())
      .then((current) => {
        setOrigin(current)
        setDraft(current)
      })
      .catch((e: unknown) => setError(e instanceof Error ? e.message : String(e)))
  }

  if (origin === null) return null
  const admitted = walletOriginAdmitted(origin)
  return (
    <section className="mx-section" aria-labelledby="wallet">
      <h2 className="mx-section__title" id="wallet">
        Wallet
      </h2>
      <form
        className="mx-row"
        onSubmit={(e) => {
          e.preventDefault()
          save(draft)
        }}
      >
        <input
          className="mx-input"
          type="url"
          value={draft}
          placeholder={WALLET_ORIGIN}
          aria-label="Wallet address"
          onFocus={(e) => e.target.select()}
          onChange={(e) => setDraft(e.target.value)}
        />
        <button type="submit" className="mx-button" disabled={draft === origin}>
          Save
        </button>
        {origin !== WALLET_ORIGIN && (
          <button type="button" className="mx-button mx-button--quiet" onClick={() => save(null)}>
            Default
          </button>
        )}
      </form>
      <span className="mx-section__meta">
        {admitted
          ? `Payments open at ${new URL(origin).host}`
          : `This build only lets a wallet answer from ${WALLET_ORIGIN_PATTERNS.join(", ")}`}
      </span>
      {error && <p className="mx-line mx-line--danger">{error}</p>}
    </section>
  )
}

/**
 * Which network a payment is made on.
 *
 * The escrow binds the chain id and the rollup version into what it checks, so an invoice paid on
 * one network cannot be claimed on another: the choice travels with the link the wallet opens, and
 * the pay page shows it before anything is signed. Only the sandbox has a node address worth
 * assuming; anything else is asked for, because guessing one would put payments on a chain nobody
 * named.
 */
function NetworkSetting() {
  const [choice, setChoice] = useState<{ name: NetworkName; nodeUrl: string } | null>(null)
  const [error, setError] = useState<string | null>(null)

  useEffect(() => {
    void readNetwork().then(setChoice)
  }, [])

  const change = (name: NetworkName) => {
    setError(null)
    const nodeUrl =
      name === "sandbox"
        ? SANDBOX_NODE_URL
        : (window.prompt(`Where does the ${name} node answer?`, choice?.nodeUrl ?? "") ?? "").trim()
    if (!nodeUrl) return
    const next = { name, nodeUrl }
    writeNetwork(next)
      .then(() => setChoice(next))
      .catch((e: unknown) => setError(e instanceof Error ? e.message : String(e)))
  }

  if (!choice) return null
  return (
    <section className="mx-section" aria-labelledby="network">
      <div className="mx-section__head">
        <h2 className="mx-section__title" id="network">
          Network
        </h2>
        <span className="mx-section__meta">{describeNetwork(choice)}</span>
      </div>
      <select
        className="mx-select"
        value={choice.name}
        onChange={(e) => change(e.target.value as NetworkName)}
        aria-label="Network"
      >
        {NETWORK_NAMES.map((name) => (
          <option key={name} value={name}>
            {name}
          </option>
        ))}
      </select>
      {error && <p className="mx-line mx-line--danger">{error}</p>}
    </section>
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
      <div className="mx-section__head">
        <h2 className="mx-section__title" id="proving">
          Proving
        </h2>
        <span className="mx-section__meta">
          {running === 0 ? "Done" : `${running} of ${jobs.length} running`}
        </span>
      </div>
      <ul className="mx-proofs">
        {[...jobs].reverse().map((job) => (
          <li className="mx-proof" key={job.id} data-state={job.status}>
            <div className="mx-proof__text">
              <span className="mx-proof__payee">{label(named.get(job.id), job)}</span>
              <span className="mx-proof__line">{proofLine(job)}</span>
            </div>
            {(job.status === "queued" || job.status === "running") && (
              <button
                type="button"
                className="mx-proof__cancel"
                onClick={() => void request({ type: "PROVE_CANCEL", id: job.id })}
              >
                Cancel
              </button>
            )}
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
  return [who, amount].filter(Boolean).join(" · ")
}

/**
 * The key this extension signs service requests under. The service refuses every request until an
 * operator registers it, so the public half is shown here with the command that does that.
 */
function ServiceKey() {
  const [publicKey, setPublicKey] = useState<string | null>(null)
  useEffect(() => {
    credentialPublicKey()
      .then(setPublicKey)
      .catch(() => setPublicKey(null))
  }, [])
  if (!publicKey) return null
  const command = `pnpm credential:register ${SERVICE_TENANT} ${publicKey}`
  return (
    <section className="mx-section" aria-labelledby="service">
      <div className="mx-section__head">
        <h2 className="mx-section__title" id="service">
          Service
        </h2>
        <span className="mx-section__meta">{SERVICE_ORIGIN}</span>
      </div>
      <p className="mx-line">Register this key with the service, from invoice-scanner:</p>
      <pre className="mx-journal__log">{command}</pre>
      <div className="mx-journal__actions">
        <button type="button" onClick={() => void navigator.clipboard.writeText(command)}>
          Copy
        </button>
      </div>
    </section>
  )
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
      </header>

      <div className="mx-sections">
        {error && <p className="mx-line mx-line--danger">{error}</p>}

        {status && !status.ready && (
          <p className="mx-line mx-line--warn">
            {EXPLAIN[status.failure ?? ""] ?? status.detail ?? "Cannot read the Gmail tab."}
          </p>
        )}

        {status?.ready && (
          <p className="mx-line">
            Gmail tab open, {status.messages === 1 ? "1 message" : `${status.messages} messages`}.
          </p>
        )}

        <NetworkSetting />

        <ProverSetting />
      <WalletSetting />

        <Proving jobs={jobs} entries={entries} />

        <ServiceKey />

        <Journal
          entries={entries}
          onReload={loadJournal}
          onClear={() => void request({ type: "SESSION_LOG_CLEAR" }).then(() => setEntries([]))}
        />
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
