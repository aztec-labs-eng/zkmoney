/**
 * The payment page, opened from the card's Pay button.
 *
 * It re-verifies rather than taking anything from the card: the card lives in a Gmail tab, and a
 * page that trusted a number handed to it through a URL would be trusting the page it came from.
 * The message id is the only thing that crosses, and it is an identifier, not content.
 *
 * Proving happens HERE, in this page, not in the service worker. The worker cannot prove — it has
 * no `Worker` at all — and MV3 terminates one long before the leaves finish, so relaying a
 * multi-minute proof through it loses the reply. This page is cross-origin isolated by the
 * manifest's COEP/COOP keys and lives as long as its tab, which is what proving needs. The worker is
 * asked only which bytes the signature covers, which is a DKIM question and its to answer.
 *
 * It is a button rather than something the page starts on load: it downloads a 64 MiB CRS and then
 * takes minutes.
 */

import { foldClaims } from "../prove/tree/claim"
import { finalizeDestination } from "../pay/destination"
import { formatMinorUnits } from "../pay/money"
import { decodeBody } from "../prove/offscreen/protocol"
import { probe, proveBody } from "../prove/offscreen/host"
import { request, type MessageVerdict } from "../background/messages"

/** Missing means the page and this script disagree about the markup, which is worth saying. */
function el(id: string): HTMLElement {
  const found = document.getElementById(id)
  if (!found) throw new Error(`pay.html has no #${id}`)
  return found
}

async function main(): Promise<void> {
  const id = decodeURIComponent(location.hash.replace(/^#/, ""))
  if (!id) return fail("No message.", "This page is opened from an invoice in Gmail.")

  let verdict: MessageVerdict
  try {
    verdict = await request({ type: "VERIFY_MESSAGE", id })
    if (!verdict.aligned || !verdict.amount) {
      return fail(
        "This invoice cannot be paid.",
        verdict.signed ? "The signature is not the supplier's own." : verdict.reason,
      )
    }

    el("title").textContent = `Pay ${verdict.amount.currency} ${verdict.amount.value}`
    el("sub").textContent = `Verified: ${verdict.payeeDomain} signed this invoice.`

    const rows = el("rows")
    add(rows, "Payee", verdict.payeeDomain ?? "")
    if (verdict.reference) add(rows, "Reference", verdict.reference)
    // The destination as the invoice printed it. A UK invoice names the pair and no IBAN, which is
    // the ordinary case rather than the exception, and reading only the IBAN offered a payer a
    // wallet for an invoice that had told them exactly where to send the money.
    if (verdict.iban) add(rows, "Pays to", group(verdict.iban))
    else if (verdict.ukAccount) {
      add(rows, "Account", verdict.ukAccount.accountNumber)
      add(rows, "Sort code", verdict.ukAccount.sortCode)
    } else add(rows, "Pays to", "a wallet, on claim")
    if (verdict.accountName) add(rows, "Account name", verdict.accountName)
    if (verdict.payoutSource === "pdf") add(rows, "Details from", "the attached PDF")
    add(rows, "Signed by", verdict.signingDomain ?? "")
    rows.hidden = false
  } catch (error) {
    return fail("Could not read this invoice.", detail(error))
  }

  // Its own try: a proving surface that fails to wire is not a message that failed to read, and
  // reporting it as one sends a reader back to the invoice for a fault in this page.
  try {
    wireProving(id, verdict)
  } catch (error) {
    el("prove-status").textContent = `Proving is unavailable here: ${detail(error)}`
  }
}

const detail = (error: unknown): string => (error instanceof Error ? error.message : String(error))

/**
 * The prove step.
 *
 * One press, no cancel: the tree is minutes of work in an offscreen document and stopping it midway
 * leaves nothing to show. Progress arrives as its own event because a page that hears nothing for
 * three minutes is indistinguishable from a broken one.
 */
function wireProving(id: string, verdict: MessageVerdict): void {
  const button = el("prove") as HTMLButtonElement
  const status = el("prove-status")
  const result = el("prove-rows")

  const blocked = probe().blocked
  if (blocked !== null) {
    status.textContent = `Cannot prove in this page: ${blocked}`
    return
  }

  button.hidden = false
  button.onclick = () => {
    button.disabled = true
    button.textContent = "Proving…"
    status.textContent = "Fetching the bytes the signature covers."
    void prove(id, status, verdict.bodyHash).then(
      (proof) => {
        button.textContent = "Proved"
        status.textContent = `${(proof.totalMs / 1000).toFixed(1)}s, entirely in this browser.`
        show(result, proof, verdict)
      },
      (error: unknown) => {
        button.disabled = false
        button.textContent = "Prove this invoice"
        status.textContent = detail(error)
      },
    )
  }
}

/** What the leaves settled about the body, before the escrow scores it. */
interface InvoiceProof {
  bytes: number
  bodyDigest: string
  candidates: number
  minorUnits: string
  proofFields: number
  totalMs: number
  /** True when the leaves' finished digest is the `bh=` the signature covers. */
  coversSignedBody: boolean
  /** What the leaves read as the payout account, reduced the way the escrow reduces it. */
  destination: ReturnType<typeof finalizeDestination>
}

/** `bh=` is base64 as the sender wrote it; a claim carries the same 32 bytes as hex. */
function hex(base64: string): string {
  return Array.from(atob(base64), (c) => c.charCodeAt(0).toString(16).padStart(2, "0")).join("")
}

async function prove(id: string, status: HTMLElement, bh: string | null): Promise<InvoiceProof> {
  const signed = await request({ type: "SIGNED_BODY", id })
  status.textContent = `${signed.bytes} signed bytes. Loading the proving key…`

  const started = Date.now()
  const report = await proveBody(decodeBody(signed.base64), {
    log: (message) => (status.textContent = message),
    onProgress: (p) => (status.textContent = `${p.done} of ${p.total} — ${p.stage} ${p.label}`),
  })
  const claim = foldClaims(report.leaves.map((leaf) => leaf.claim))
  const digest = claim.bodyDigest.join("")
  return {
    bytes: signed.bytes,
    // The one thing that makes this a proof about the SIGNED bytes rather than about whatever the
    // worker handed over: the signature covers `bh=`, and the leaves finished to this digest.
    coversSignedBody: bh === null ? false : digest === hex(bh),
    destination: finalizeDestination(claim.dest),
    // The leaves hash the body they were handed. A digest that is not the signed body's would be a
    // proof about other bytes, and a reader cannot see that from the figure alone.
    bodyDigest: claim.bodyDigest.join(""),
    candidates: claim.candCount,
    minorUnits: claim.maxMinor,
    proofFields: report.leaves.reduce((n, leaf) => n + leaf.proofFields.length, 0),
    totalMs: Date.now() - started,
  }
}

/**
 * What the leaves settle, said as what it is.
 *
 * The claim carries the LARGEST figure the sweep found, not the payable total. Choosing among the
 * figures is `invoice_escrow::score::pick`, which is real — but it runs inside the escrow's private
 * function, and this page proves leaves and nothing else. So landing the scorer did not make a
 * proven total available here and would not: what would is running the deposit, which needs a
 * witness nothing builds yet.
 *
 * So this reports a complete set and its maximum, which is what the leaves actually establish, and
 * says the choice is unproven. The two coincide on most invoices, which is exactly why calling the
 * maximum "the total" would go unnoticed until an invoice where they differ.
 */
function show(list: HTMLElement, proof: InvoiceProof, verdict: MessageVerdict): void {
  const currency = verdict.amount?.currency ?? "GBP"

  // Leaves that read no figures did not disagree with the card, they never saw the number.
  // Reporting the first as the second sends a payer after the wrong thing, and it is the ordinary
  // case: the sweep reads the bytes as sent, and a total inside a PDF or a base64 part is not among
  // them.
  if (proof.candidates === 0) {
    add(list, "Figures found", "none in the signed bytes")
    add(
      list,
      "Why",
      "The sweep reads the bytes as sent. A total inside an attachment, inside an encoded part, or printed with no currency mark is not among them.",
    )
  } else {
    const largest = formatMinorUnits(BigInt(proof.minorUnits), currency)
    add(list, "Figures found", String(proof.candidates))
    add(list, "Largest of them", largest)
    // Not "does the proof agree with the card". The sweep finds a figure by its currency mark, so a
    // total printed without one is absent from the set, and the largest of what was found says
    // nothing about what was not. Two of three real invoices print their total bare.
    add(
      list,
      "Card's total among them",
      largest === `${verdict.amount?.value} ${currency}` ? "it is the largest" : "not the largest",
    )
  }

  // The account the PROOF read, reduced exactly as the escrow reduces it, against the account the
  // reader showed on the card. A disagreement means the payer is being offered an account no proof
  // can be made about, which is the one failure this page exists to make visible.
  if (proof.destination.named) {
    const printed = verdict.iban ?? (verdict.ukAccount ? "the UK account on the card" : null)
    add(list, "Account it read", `${proof.destination.via}, from the signed bytes`)
    add(
      list,
      "Card's account",
      printed === null ? "the card read none" : "read from the same bytes, unproven here",
    )
  } else {
    add(list, "Account it read", proof.destination.refusal)
  }

  add(list, "Signed bytes", `${proof.bytes}`)
  add(list, "Body digest", proof.bodyDigest)
  // Without this the digest is a number a reader cannot act on. With it, the proof is about the
  // bytes the supplier's own key signed.
  add(
    list,
    "Covers the signed body",
    proof.coversSignedBody
      ? "yes: it finishes at the signature's bh="
      : "NO: this proof is not about the signed bytes",
  )
  add(list, "Proof size", `${proof.proofFields} fields`)
  list.hidden = false
}

function fail(title: string, detail: string): void {
  el("title").textContent = title
  el("sub").textContent = detail
}

function add(list: HTMLElement, label: string, value: string): void {
  const dt = document.createElement("dt")
  dt.textContent = label
  const dd = document.createElement("dd")
  dd.textContent = value
  list.append(dt, dd)
}

/** Groups of four, the way a human checks an account against a bank statement. */
const group = (iban: string): string => iban.replace(/(.{4})(?=.)/g, "$1 ")

void main()
