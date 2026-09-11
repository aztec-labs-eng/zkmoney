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
import type { ProvabilityLevel } from "../prove/provability"
import type { ProofJob } from "../prove/queue/store"
import { duration, proofLine, watchJob } from "../prove/queue/watch"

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
  card.appendChild(part("p", "status", "Checking the signature…"))
  anchor.parent.insertBefore(card, anchor.before)

  try {
    render(card, await verify(site.id))
  } catch (error) {
    fail(card, error instanceof Error ? error.message : String(error))
  }
}

function fail(card: HTMLElement, detail: string): void {
  card.dataset.state = "unknown"
  card.replaceChildren(said("Could not check this message", detail))
}

/**
 * Who is paid, how much, and how far it is proved, in the pay page's words and marks. Everything
 * else is on the pay page, one press away.
 *
 * Refusals are never collapsed into one. An unaligned pass is a fact about a mail platform rather
 * than about the supplier, a rotated key is age, and an unmatched hash is the alarming one.
 */
function render(card: HTMLElement, verdict: MessageVerdict): void {
  card.replaceChildren()

  if (!verdict.signed) {
    // An unrecognised gateway and a forgery both fail the hash, and only one is alarming.
    if (verdict.rebuilt) {
      card.dataset.state = "aged"
      card.append(
        said(
          "Your mail gateway rewrote this message",
          "The signed bytes no longer exist. Nothing suggests anyone else changed them.",
        ),
        trace(verdict),
      )
      return
    }
    const refusal = UNSIGNED[verdict.outcome]
    card.dataset.state = refusal?.state ?? "unsigned"
    const detail =
      verdict.outcome === "hash-mismatch" && !verdict.repair
        ? "Changed in transit or forged, or by a mail gateway this extension does not know."
        : refusal?.detail ?? verdict.reason
    card.append(said(refusal?.title ?? "Not verified", detail), trace(verdict))
    return
  }
  if (!verdict.aligned) {
    card.dataset.state = "unaligned"
    card.append(
      said(
        `Signed by ${verdict.signingDomain ?? "another domain"}, not the sender`,
        "A mail platform's signature cannot authorise a payment.",
      ),
    )
    return
  }

  card.dataset.state = verdict.expiredAt ? "expired" : "verified"
  card.append(head(verdict), signedBy(verdict))
  // The signature verified, so a missing total is a failure of the read. Say what was read.
  card.append(verdict.amount ? foot(verdict) : trace(verdict))
}

/** Who is paid, then how much: the pay page's order. */
function head(verdict: MessageVerdict): HTMLElement {
  const row = part("div", "head")
  row.append(
    part(
      "strong",
      "payee",
      verdict.payee?.name ?? verdict.accountName ?? verdict.payeeDomain ?? "",
    ),
  )
  const amount = verdict.amount
  const figure = part(
    "span",
    "amount",
    amount ? `${amount.currency} ${amount.value}` : "No total found",
  )
  if (!amount) figure.dataset.missing = ""
  row.append(figure)
  return row
}

/** The pay page's first row. The browser checked it, so its mark is verified, not proved. */
function signedBy(verdict: MessageVerdict): HTMLElement {
  const row = part("p", "signed", `Signed by ${verdict.payeeDomain ?? ""}`)
  const mark = part("span", "mark")
  mark.dataset.mark = "verified"
  mark.setAttribute("role", "img")
  mark.setAttribute("aria-label", "verified")
  row.append(mark)
  // It still verifies, and an invoice is a record rather than a login.
  if (verdict.expiredAt) {
    row.title = `Signing window closed on ${new Date(verdict.expiredAt).toLocaleDateString()}`
  }
  return row
}

function foot(verdict: MessageVerdict): HTMLElement {
  const row = part("div", "foot")
  row.append(proofState(verdict), payButton(verdict))
  return row
}

/**
 * The invoice proof, as it runs. Reading the message starts it and it takes minutes, so the reader
 * sees where it has got to without leaving their mail. Its dot is the pay page's Proved step.
 */
function proofState(verdict: MessageVerdict): HTMLElement {
  const row = part("p", "proof")
  const { level, reasons } = verdict.provability
  watching.set(
    row,
    watchJob(verdict.id, (job) => {
      row.dataset.state = job?.status ?? (level === "none" ? "none" : "idle")
      row.textContent = proofText(job, level)
      // Why a proof stopped, or why it can only be partial, is a hover away, not a paragraph.
      row.title = job?.status === "failed" ? job.error ?? "" : reasons.join("; ")
    }),
  )
  return row
}

function proofText(job: ProofJob | null, level: ProvabilityLevel): string {
  if (!job) return level === "none" ? "Cannot be proved" : "Not proved yet"
  if (job.status === "failed") return "Proof stopped"
  if (job.status !== "done") return proofLine(job)
  return job.finishedAt !== null && job.startedAt !== null
    ? `Proved in ${duration(job.finishedAt - job.startedAt)}`
    : "Proved"
}

/** Opens the pay page, which re-verifies. Only the message id crosses. */
function payButton(verdict: MessageVerdict): HTMLElement {
  const button = part("button", "pay", "Review and pay")
  button.type = "button"
  button.onclick = () => {
    button.disabled = true
    button.textContent = "Opening…"
    void request({ type: "PAY_INVOICE", id: verdict.id }).then(
      () => {
        button.disabled = false
        button.textContent = "Review and pay"
      },
      () => {
        button.disabled = false
        button.textContent = "Could not open, try again"
      },
    )
  }
  return button
}

/**
 * The trace, and the message it is about. Collapsed, and it goes nowhere on its own: the copy
 * button is a deliberate act, because a raw invoice carries an account number.
 */
function trace(verdict: MessageVerdict): HTMLElement {
  const details = document.createElement("details")
  details.append(part("summary", "summary", "What the check saw"))
  details.append(part("pre", "tail", [...verdict.log, ...verdict.parse].join("\n")))

  const raw = verdict.raw
  if (raw) {
    const copy = part(
      "button",
      "copy",
      `Copy the message, ${raw.bytes} bytes${raw.truncated ? ", truncated" : ""}`,
    )
    copy.type = "button"
    copy.onclick = () => {
      void navigator.clipboard.writeText(raw.text).then(
        () => (copy.textContent = "Copied"),
        () => (copy.textContent = "Could not copy"),
      )
    }
    details.append(copy, part("pre", "tail", raw.text))
  }
  return details
}

function said(title: string, detail: string): HTMLElement {
  const wrap = part("div", "said")
  wrap.append(part("strong", "title", title))
  if (detail) wrap.append(part("p", "note", detail))
  return wrap
}

/** An element of the card, under the card's own class prefix so no Gmail rule matches it. */
function part<K extends keyof HTMLElementTagNameMap>(
  tag: K,
  name: string,
  text?: string,
): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag)
  node.className = `${CARD}-${name}`
  if (text !== undefined) node.textContent = text
  return node
}

/**
 * Why a message did not verify, in the reader's terms. These differ in kind, not degree: a rotated
 * selector can never be checked again, which is ordinary for old mail, while an unmatched hash
 * means the bytes changed after signing.
 */
const UNSIGNED: Record<string, { state: string; title: string; detail: string }> = {
  "selector-missing": {
    state: "aged",
    title: "Too old to check",
    detail: "The sender retired the signing key. Common for older mail, and not a sign of change.",
  },
  "hash-mismatch": {
    state: "unsigned",
    title: "Altered after signing",
    detail: "Changed in transit, or forged.",
  },
  "rejected-l-tag": {
    state: "unsigned",
    title: "Signed in part only",
    detail: "Its signature lets text be added after signing, so it is refused.",
  },
  "unsupported-algorithm": {
    state: "unsigned",
    title: "Weak signature",
    detail: "Signed with rsa-sha1 or a key too short to rely on.",
  },
  "dns-error": {
    state: "aged",
    title: "Could not reach the sender's key",
    detail: "The DNS lookup failed. A network problem, not a fact about the message.",
  },
}
