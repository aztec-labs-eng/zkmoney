/**
 * The card, injected into the message you are reading.
 *
 * This is the extension's whole surface. There is no mailbox scan and no digest: a scan is what a
 * server with a standing grant does, and this has neither. It reads the one message on screen, and
 * only while it is on screen.
 *
 * Gmail never reloads, so nothing here can run once at `document_end` and be finished. A
 * MutationObserver re-reconciles on every DOM settle, and a card keyed by message id is placed at
 * most once per message. Reconciliation is idempotent by construction: the card's presence in the
 * DOM is the record that the work was done.
 */

import { anchorFor, messageSites, type MessageSite } from "./messageNodes"
import { request, type MessageVerdict } from "../background/messages"

const CARD = "obsidion-invoice-card"
const CLAIMED = "data-obsidion-claimed"

/** Gmail settles in bursts; one reconcile per burst is enough and keeps this off the paint path. */
const SETTLE_MS = 250

let timer: number | undefined

const observer = new MutationObserver(() => {
  clearTimeout(timer)
  timer = setTimeout(reconcile, SETTLE_MS) as unknown as number
})

observer.observe(document.documentElement, { childList: true, subtree: true })
reconcile()

function reconcile(): void {
  for (const site of messageSites()) {
    if (site.host.hasAttribute(CLAIMED)) continue
    site.host.setAttribute(CLAIMED, site.id)
    void mount(site)
  }
}

async function mount(site: MessageSite): Promise<void> {
  const anchor = anchorFor(site)
  if (!anchor) return

  const card = document.createElement("div")
  card.className = `${CARD} ${CARD}-${site.view}`
  card.dataset.state = "checking"
  card.textContent = site.view === "list" ? "…" : "Checking this invoice's signature…"
  anchor.parent.insertBefore(card, anchor.before)

  try {
    render(card, await verify(site.id), site)
  } catch (error) {
    fail(card, error instanceof Error ? error.message : String(error))
  }
}

const verify = (id: string): Promise<MessageVerdict> => request({ type: "VERIFY_MESSAGE", id })

function fail(card: HTMLElement, detail: string): void {
  card.dataset.state = "unknown"
  card.textContent = ""
  card.appendChild(line("Could not check this message", detail))
}

/**
 * Four states, never collapsed into two. An unaligned pass is a fact about a mail platform rather
 * than about the supplier, and "not an invoice" is not a verification failure.
 */
function render(card: HTMLElement, verdict: MessageVerdict, site: MessageSite): void {
  card.textContent = ""

  // A list row has no room for an argument. It shows a button when there is one, and nothing at
  // all otherwise: fifty rows of "not an invoice" is noise, not information.
  if (site.view === "list") {
    if (verdict.signed && verdict.aligned && verdict.amount) card.appendChild(payButton(verdict))
    else card.remove()
    return
  }

  if (!verdict.signed) {
    card.dataset.state = "unsigned"
    card.appendChild(line("Not verified", verdict.reason))
    return
  }
  if (!verdict.aligned) {
    card.dataset.state = "unaligned"
    card.appendChild(
      line(
        `Signed by ${verdict.signingDomain ?? "another domain"}, not the sender`,
        "That is the mail platform's signature, not this supplier's. It cannot authorise a payment.",
      ),
    )
    return
  }

  card.dataset.state = verdict.expiredAt ? "expired" : "verified"
  card.appendChild(
    verdict.expiredAt
      ? line(
          `Verified: ${verdict.payeeDomain} signed this invoice`,
          `The signature's own validity window closed on ${new Date(
            verdict.expiredAt,
          ).toLocaleDateString()}. It still verifies, and an invoice is a historical fact rather than a login, so this is shown rather than refused.`,
        )
      : line(`Verified: ${verdict.payeeDomain} signed this invoice`, ""),
  )

  if (!verdict.amount) {
    card.appendChild(line("No payable total found", "Nothing here can be paid automatically."))
    return
  }

  const rows = document.createElement("dl")
  add(rows, "Amount", `${verdict.amount.currency} ${verdict.amount.value}`)
  if (verdict.reference) add(rows, "Reference", verdict.reference)
  add(rows, "Pays to", verdict.iban ? group(verdict.iban) : "a wallet, on claim")
  card.appendChild(rows)

  card.appendChild(payButton(verdict))

  const note = document.createElement("p")
  note.className = `${CARD}-note`
  note.textContent =
    "Read from the bytes the signature covers. The total is not proven yet, so check it against the invoice before paying."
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

/** Groups of four, the way a human checks an account against a bank statement. */
const group = (iban: string): string => iban.replace(/(.{4})(?=.)/g, "$1 ")
