/**
 * The payment page, opened from the card's Pay button.
 *
 * It re-verifies rather than taking anything from the card: the card lives in a Gmail tab, and a
 * page that trusted a number handed to it through a URL would be trusting the page it came from.
 * The message id is the only thing that crosses, and it is an identifier, not content.
 *
 * Proving does not happen here. This page asks for it and watches; the work runs in the offscreen
 * document, which is not a tab and outlives every one of them. So the button starts a proof, the
 * reader can close the page, and reopening it reattaches to a run in progress or shows the proof
 * that finished while they were away. Everything shown is read back out of `chrome.storage`, which
 * is the only thing both the document and this page can reach.
 *
 * It is a button rather than something the page starts on load: it downloads a 64 MiB CRS and then
 * takes minutes.
 */

import { foldClaims } from "../prove/tree/claim"
import { finalizeDestination } from "../pay/destination"
import { formatMinorUnits } from "../pay/money"
import {
  jobKey,
  readEnv,
  readJob,
  readResult,
  resultKey,
  type StoredProof,
} from "../prove/queue/store"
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
 * One press, no cancel once it starts: the tree is minutes of work and stopping it midway leaves
 * nothing to show. What the press buys is a job in the queue — the offscreen document proves it
 * whether or not this page is still open, and this page only ever reads the record back.
 */
function wireProving(id: string, verdict: MessageVerdict): void {
  const button = el("prove") as HTMLButtonElement
  const status = el("prove-status")
  const rows = el("prove-rows")

  const render = async (): Promise<void> => {
    const job = await readJob(id)
    if (job === null || job.status === "failed") {
      button.hidden = false
      button.disabled = false
      button.textContent = job === null ? "Prove this invoice" : "Try again"
      status.textContent = job?.error ? `Proving stopped: ${job.error}` : await ready()
      return
    }

    button.hidden = true
    if (job.status === "queued") {
      status.textContent = "Queued. It starts when the invoice ahead of it finishes."
      return
    }
    if (job.status === "running") {
      const of = job.total > 0 ? `${job.done} of ${job.total} leaves` : "starting"
      status.textContent = `${of} — ${job.note}. This keeps going if you close the page.`
      return
    }

    const proof = await readResult(id)
    if (proof === null) {
      status.textContent = "Proved, but the proof has been dropped to save space. Prove it again."
      button.hidden = false
      button.textContent = "Prove again"
      return
    }
    const kept = (job.resultBytes / 1024).toFixed(0)
    status.textContent = `${(proof.totalMs / 1000).toFixed(1)}s, entirely in this browser. ${kept} KB kept here.`
    show(rows, summarise(proof, verdict.bodyHash), verdict)
  }

  // The document writes through the worker, and both write here, so this is what a page watches.
  chrome.storage.onChanged.addListener((changes, area) => {
    if (area === "local" && (jobKey(id) in changes || resultKey(id) in changes)) void render()
  })

  button.onclick = () => {
    button.disabled = true
    status.textContent = "Reading the bytes the signature covers…"
    void request({ type: "PROVE_START", id }).then(
      () => render(),
      (error: unknown) => {
        button.disabled = false
        status.textContent = detail(error)
      },
    )
  }

  void render()
}

/** What the last proving document found where it runs. Absent until one has started once. */
async function ready(): Promise<string> {
  const env = await readEnv()
  if (env?.blocked) return `Proving cannot run in this browser: ${env.blocked}`
  const threads = env ? `on ${env.hardwareConcurrency} threads ` : ""
  return `Proving runs in the background ${threads}and takes minutes. You can close this page.`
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

/** `bh=` is base64 as the sender wrote it; a claim carries the same 32 bytes as two halves. */
function hex(base64: string): string {
  return Array.from(atob(base64), (c) => c.charCodeAt(0).toString(16).padStart(2, "0")).join("")
}

/** The claim's digest as 32 bytes: two field elements, sixteen bytes each. */
const digestHex = (digest: readonly [string, string]): string =>
  digest.map((half) => BigInt(half).toString(16).padStart(32, "0")).join("")

function summarise(proof: StoredProof, bh: string | null): InvoiceProof {
  const claim = foldClaims(proof.leaves.map((leaf) => leaf.claim))
  const digest = digestHex(claim.bodyDigest)
  return {
    bytes: proof.bytes,
    // The one thing that makes this a proof about the SIGNED bytes rather than about whatever was
    // handed over: the signature covers `bh=`, and the leaves finished to this digest.
    coversSignedBody: bh === null ? false : digest === hex(bh),
    destination: finalizeDestination(claim.dest),
    bodyDigest: digest,
    candidates: claim.candCount,
    minorUnits: claim.maxMinor,
    proofFields: proof.leaves.reduce((n, leaf) => n + leaf.proofFields.length, 0),
    totalMs: proof.totalMs,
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
  list.replaceChildren()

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
