/**
 * The card, injected into the message you are reading.
 *
 * This is the extension's whole surface. There is no mailbox scan and no digest: a scan is what a
 * server with a standing grant does, and this has neither. It reads the one message on screen, and
 * only while it is on screen.
 *
 * The conversation view only. A list row does not carry enough to decide a payment on, and a Pay
 * button beside fifty of them invites paying the wrong one.
 *
 * Gmail never reloads, so nothing here can run once at `document_end` and be finished. A
 * MutationObserver re-reconciles on every DOM settle, and a card keyed by message id is placed at
 * most once per message. Reconciliation is idempotent by construction: the card's presence in the
 * DOM is the record that the work was done.
 */

import { anchorFor, messageSites, type MessageSite } from "./messageNodes"
import { request, type MessageVerdict } from "../background/messages"
import { formatMinorUnits } from "../pay/money"
import { readResult, type ProofJob } from "../prove/queue/store"
import { proofLine, watchJob } from "../prove/queue/watch"
import { foldClaims } from "../prove/tree/claim"

const CARD = "obsidion-invoice-card"
const CLAIMED = "data-obsidion-claimed"

/** Gmail settles in bursts; one reconcile per burst is enough and keeps this off the paint path. */
const SETTLE_MS = 250

let timer: number | undefined

/** One storage subscription per card on screen, reaped when Gmail drops the card. */
const watching = new Map<HTMLElement, () => void>()

const observer = new MutationObserver(() => {
  clearTimeout(timer)
  timer = setTimeout(reconcile, SETTLE_MS) as unknown as number
})

observer.observe(document.documentElement, { childList: true, subtree: true })
reconcile()

function reconcile(): void {
  // Gmail discards a thread's nodes when the reader leaves it, and a storage subscription over a
  // detached card would hold that card in memory for the life of the tab.
  for (const [row, stop] of watching) {
    if (row.isConnected) continue
    stop()
    watching.delete(row)
  }
  for (const site of messageSites()) {
    if (site.host.hasAttribute(CLAIMED)) continue
    site.host.setAttribute(CLAIMED, site.id)
    void mount(site)
  }
}

/**
 * A declaration, not a `const`. `reconcile()` runs while this module is still evaluating, and
 * `mount` reads this binding before its first `await`, so an arrow assigned below `mount` is in the
 * temporal dead zone for the first message already on screen at `document_end`.
 */
function verify(id: string): Promise<MessageVerdict> {
  return request({ type: "VERIFY_MESSAGE", id })
}

async function mount(site: MessageSite): Promise<void> {
  const anchor = anchorFor(site)
  if (!anchor) return

  const card = document.createElement("div")
  card.className = CARD
  card.dataset.state = "checking"
  card.textContent = "Checking the signature…"
  anchor.parent.insertBefore(card, anchor.before)

  try {
    render(card, await verify(site.id))
  } catch (error) {
    fail(card, error instanceof Error ? error.message : String(error))
  }
}

function fail(card: HTMLElement, detail: string): void {
  card.dataset.state = "unknown"
  card.textContent = ""
  card.appendChild(line("Could not check this message", detail))
}

/**
 * Four states, never collapsed into two. An unaligned pass is a fact about a mail platform rather
 * than about the supplier, and "not an invoice" is not a verification failure.
 */
function render(card: HTMLElement, verdict: MessageVerdict): void {
  card.textContent = ""

  if (!verdict.signed) {
    const said = UNSIGNED[verdict.outcome]
    card.dataset.state = said?.state ?? "unsigned"
    // An unrecognised gateway and a forgery both fail the hash, and only one is alarming. Say which
    // this looks like rather than leaving the reader to assume the worse one.
    if (verdict.rebuilt) {
      card.dataset.state = "aged"
      card.appendChild(
        line(
          "Your mail gateway rewrote this message",
          "It was decoded and written out again on the way in, so the bytes the sender signed no longer exist. Nothing suggests anyone else altered it.",
        ),
      )
      card.appendChild(debugDetails(verdict))
      return
    }

    const detail =
      verdict.outcome === "hash-mismatch" && !verdict.repair
        ? `${
            said!.detail
          } No known gateway edit reproduced the signed body, so this may be a gateway not recognised here.`
        : said?.detail ?? verdict.reason
    card.appendChild(line(said?.title ?? "Not verified", detail))
    card.appendChild(debugDetails(verdict))
    return
  }
  if (!verdict.aligned) {
    card.dataset.state = "unaligned"
    card.appendChild(
      line(
        `Signed by ${verdict.signingDomain ?? "another domain"}, not the sender`,
        "That is the mail platform's signature, not the supplier's. It cannot authorise a payment.",
      ),
    )
    return
  }

  card.dataset.state = verdict.expiredAt ? "expired" : "verified"
  card.appendChild(
    verdict.expiredAt
      ? line(
          `Verified: ${verdict.payeeDomain} signed this invoice`,
          `Its signing window closed on ${new Date(
            verdict.expiredAt,
          ).toLocaleDateString()}. It still verifies, and an invoice is a record rather than a login, so it is shown.`,
        )
      : line(`Verified: ${verdict.payeeDomain} signed this invoice`, ""),
  )

  if (!verdict.amount) {
    card.appendChild(line("No total found", "Nothing here can be paid automatically."))
    card.appendChild(provabilityRow(verdict))
    // The signature verified, so this failure is in the read, not the message. Say what was read.
    card.appendChild(debugDetails(verdict))
    return
  }

  const rows = document.createElement("dl")
  // Who the document names. Not the signer: a platform signs for the supplier it bills for.
  if (verdict.payee) add(rows, "Payee", verdict.payee.name)
  if (verdict.payee?.address) {
    const a = verdict.payee.address
    add(
      rows,
      "Address",
      [a.streetLine1, [a.postalCode, a.city].filter(Boolean).join(" ")].join(", "),
    )
  }
  add(rows, "Amount", `${verdict.amount.currency} ${verdict.amount.value}`)
  // Where the figure came from. A PDF total is what the document says it prints, which is a
  // weaker claim than a figure the signed bytes decode to, and a reader should be told which.
  if (verdict.amount.source === "pdf") add(rows, "Read from", "the attached PDF")
  if (verdict.reference) add(rows, "Reference", verdict.reference)
  // The destination as the invoice printed it. A UK invoice names the pair and no IBAN, which is
  // the ordinary case here rather than the exception.
  if (verdict.iban) add(rows, "Pays to", group(verdict.iban))
  else if (verdict.ukAccount) {
    add(rows, "Account", verdict.ukAccount.accountNumber)
    add(rows, "Sort code", verdict.ukAccount.sortCode)
  } else add(rows, "Pays to", "a wallet, on claim")
  if (verdict.accountName) add(rows, "Account name", verdict.accountName)
  // Only when the account came from somewhere other than the figure did.
  if (verdict.payoutSource && verdict.payoutSource !== verdict.amount.source) {
    add(rows, "Account from", verdict.payoutSource === "pdf" ? "the attached PDF" : "the message")
  }
  card.appendChild(rows)
  card.appendChild(provabilityRow(verdict))

  card.appendChild(payButton(verdict))
  const note = document.createElement("p")
  note.className = `${CARD}-note`
  note.textContent = UNPROVED
  card.appendChild(proofRow(verdict, note))
  card.appendChild(note)
}

/**
 * Eligible means: the supplier's own domain signed this message, and it names a total. Anything
 * short of that gets a disabled button saying which half is missing, because a payer who cannot
 * see why they are blocked assumes the extension is broken.
 */
function payButton(verdict: MessageVerdict): HTMLElement {
  const button = document.createElement("button")
  button.className = `${CARD}-pay`
  button.type = "button"
  button.textContent = `Pay ${verdict.amount!.currency} ${verdict.amount!.value}`
  button.onclick = () => {
    button.disabled = true
    button.textContent = "Opening…"
    void request({ type: "PAY_INVOICE", id: verdict.id }).catch(() => {
      button.disabled = false
      button.textContent = "Could not open the payment"
    })
  }
  return button
}

/**
 * The proof of this invoice, as it runs.
 *
 * Reading the message starts the proof and it takes minutes, so the reader is told where it has got
 * to without leaving their mail. Hidden until there is a job, because an invoice the queue was too
 * full to take has no progress to report.
 */
function proofRow(verdict: MessageVerdict, note: HTMLElement): HTMLElement {
  const row = document.createElement("p")
  row.className = `${CARD}-proof`
  row.hidden = true
  watching.set(
    row,
    watchJob(verdict.id, (job) => {
      row.hidden = job === null
      void footer(job, verdict).then((text) => (note.textContent = text))
      if (!job) return
      row.dataset.state = job.status
      row.textContent = proofLine(job)
    }),
  )
  return row
}

const UNPROVED =
  "Read from the signed bytes. Not proved yet, so check the total against the invoice."

/**
 * Whether the proofs behind this card can close, decided before any run. A reader waiting on a
 * proof that can only ever be partial is told so here, and one that would be pointless is not
 * started at all.
 */
function provabilityRow(verdict: MessageVerdict): HTMLElement {
  const { level, reasons } = verdict.provability
  const row = document.createElement("p")
  row.className = `${CARD}-provability`
  row.dataset.level = level
  row.textContent = `Proof: ${level}${reasons.length ? `: ${reasons.join("; ")}` : ""}`
  return row
}

/**
 * The line under the button, which has to agree with the proof's state: "not proved yet" beside
 * "Proved in 3m" is two claims and one of them is false.
 *
 * The leaves publish the figures they found and the largest of them, not the total; the choice is
 * the escrow's. So a finished proof says whether the card's total is that largest figure, and a
 * proof that read no figure (a total inside a PDF, or printed bare) says so.
 */
async function footer(job: ProofJob | null, verdict: MessageVerdict): Promise<string> {
  if (job?.status !== "done") return UNPROVED
  const proof = await readResult(job.id)
  if (!proof) return "The proof was dropped to save space, so check the total against the invoice."
  const claim = foldClaims(proof.leaves.map((leaf) => leaf.claim))
  if (claim.candCount === 0)
    return "The proof read no figure, so check the total against the invoice."
  const largest = formatMinorUnits(BigInt(claim.maxMinor), verdict.amount!.currency)
  return largest === `${verdict.amount!.value} ${verdict.amount!.currency.toUpperCase()}`
    ? "The total is the largest figure the proof found."
    : "The total is not the largest figure the proof found, so check it against the invoice."
}

/**
 * The trace, and the message it is about. Collapsed, and it goes nowhere on its own — the copy
 * button is a deliberate act, because a raw invoice carries an account number.
 */
function debugDetails(verdict: MessageVerdict): HTMLElement {
  const details = document.createElement("details")
  const summary = document.createElement("summary")
  summary.textContent = "What the check saw"
  details.appendChild(summary)

  const log = document.createElement("pre")
  log.className = `${CARD}-tail`
  log.textContent = [...verdict.log, ...verdict.parse].join("\n")
  details.appendChild(log)

  if (verdict.raw) {
    const copy = document.createElement("button")
    copy.className = `${CARD}-pay`
    copy.type = "button"
    copy.textContent = `Copy the message (${verdict.raw.bytes} bytes${
      verdict.raw.truncated ? ", truncated" : ""
    })`
    copy.onclick = () => {
      void navigator.clipboard.writeText(verdict.raw!.text).then(
        () => (copy.textContent = "Copied"),
        () => (copy.textContent = "Could not copy"),
      )
    }
    details.appendChild(copy)

    const raw = document.createElement("pre")
    raw.className = `${CARD}-tail`
    raw.textContent = verdict.raw.text
    details.appendChild(raw)
  }
  return details
}

function line(title: string, detail: string): HTMLElement {
  const wrap = document.createElement("div")
  const strong = document.createElement("strong")
  strong.textContent = title
  wrap.appendChild(strong)
  if (detail) {
    const p = document.createElement("p")
    p.className = `${CARD}-note`
    p.textContent = detail
    wrap.appendChild(p)
  }
  return wrap
}

function add(list: HTMLElement, label: string, value: string): void {
  const dt = document.createElement("dt")
  dt.textContent = label
  const dd = document.createElement("dd")
  dd.textContent = value
  list.appendChild(dt)
  list.appendChild(dd)
}

/**
 * Why a message did not verify, in the reader's terms.
 *
 * These differ in kind, not degree. A rotated selector means the signature can never be checked
 * again, which is ordinary for old mail. An unmatched hash means the bytes changed after signing,
 * which is the one that should alarm someone. Collapsing them into "not verified" throws away the
 * only distinction that matters.
 */
const UNSIGNED: Record<string, { state: string; title: string; detail: string }> = {
  "selector-missing": {
    state: "aged",
    title: "Too old to check",
    detail:
      "The sender has rotated away the signing key, so this can never be verified again. Ordinary for older mail, and not a sign it was altered.",
  },
  "hash-mismatch": {
    state: "unsigned",
    title: "Altered after signing",
    detail: "The signature does not match these bytes. Changed in transit, or forged.",
  },
  "rejected-l-tag": {
    state: "unsigned",
    title: "Signed in part only",
    detail: "An l= tag lets content be appended after signing, so this is refused outright.",
  },
  "unsupported-algorithm": {
    state: "unsigned",
    title: "Signed with an algorithm that means nothing",
    detail: "rsa-sha1 or a key too weak to rely on.",
  },
  "dns-error": {
    state: "aged",
    title: "Could not reach the sender's key",
    detail: "The DNS lookup failed. A network problem, not a fact about the message.",
  },
}

/** Groups of four, the way a human checks an account against a bank statement. */
const group = (iban: string): string => iban.replace(/(.{4})(?=.)/g, "$1 ")
