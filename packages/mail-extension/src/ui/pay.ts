/**
 * The payment page, opened from the card's Pay button.
 *
 * It re-verifies rather than taking anything from the card: the card lives in a Gmail tab, and a
 * page that trusted a number handed to it through a URL would be trusting the page it came from.
 * The message id is the only thing that crosses, and it is an identifier, not content.
 *
 * Proving is a second, deliberate act. It runs the signed body through the recursion tree in this
 * browser, takes minutes, and settles the figure — so it is a button rather than something the page
 * starts on load.
 */

import { formatMinorUnits } from "../pay/money"
import {
  request,
  type InvoiceProof,
  type MessageVerdict,
  type ProveProgressEvent,
} from "../background/messages"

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

  chrome.runtime.onMessage.addListener((message: unknown) => {
    const progress = message as ProveProgressEvent
    if (progress?.type !== "PROVE_PROGRESS" || progress.id !== id) return
    status.textContent = `${progress.done} of ${progress.total} — ${progress.label}`
  })

  button.hidden = false
  button.onclick = () => {
    button.disabled = true
    button.textContent = "Proving…"
    status.textContent = "Starting the proving document."
    void request({ type: "PROVE_INVOICE", id })
      .then((proof) => {
        button.textContent = "Proved"
        status.textContent = `${(proof.totalMs / 1000).toFixed(1)}s, entirely in this browser.`
        show(result, proof, verdict)
      })
      .catch((error: unknown) => {
        button.disabled = false
        button.textContent = "Prove this invoice"
        status.textContent = error instanceof Error ? error.message : String(error)
      })
  }
}

function show(list: HTMLElement, proof: InvoiceProof, verdict: MessageVerdict): void {
  const currency = verdict.amount?.currency ?? "GBP"

  // A tree that read no figures did not disagree with the card — it never saw the number. The two
  // are different facts and reporting the first as the second sends a payer after the wrong thing.
  // It happens for the ordinary invoice: the tree sweeps the signed bytes as they were sent, and a
  // total inside a PDF attachment, or inside a base64 text part, is not among them.
  if (proof.candidates === 0) {
    add(list, "Proven total", "none — the tree found no figure in the signed bytes")
    add(
      list,
      "Why",
      "The total is in an attachment or an encoded part. The tree reads the bytes as sent, and does not open either yet.",
    )
  } else {
    const proven = formatMinorUnits(BigInt(proof.minorUnits), currency)
    add(list, "Proven total", proven)
    // Two implementations read the figure. A payer shown one and paying the other has been told
    // nothing useful.
    add(
      list,
      "Agrees with the card",
      proven === `${verdict.amount?.value} ${currency}` ? "yes" : "no, do not pay this",
    )
  }

  add(list, "Figures considered", String(proof.candidates))
  add(list, "Signed bytes", `${proof.bytes}`)
  add(list, "Body digest", proof.bodyDigest)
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
