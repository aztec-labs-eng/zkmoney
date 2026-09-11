/**
 * The payment page, opened from the card's Pay button.
 *
 * It re-verifies rather than taking anything from the card: the card lives in a Gmail tab, and a
 * page that trusted a number handed to it through a URL would be trusting the page it came from.
 * The message id is the only thing that crosses, and it is an identifier, not content.
 *
 * The page is the payment's state machine, shown as a stepper: scanned, extracted, payment
 * created, proved, funded. Each step's line says what has happened and no more. Under it, one
 * table holds what was read, and each row carries its own mark: read, verified, or proved. The
 * marks move as proofs land. What the proofs published in full is folded under Details.
 *
 * One press does everything: it files, quotes and pays through the service, makes sure the
 * invoice proof is queued, and once the service has answered and the leaves have landed it proves
 * the payout over the deposit the service created. A wallet payment has no deposit, so the payout
 * half is skipped and the claim link shown.
 *
 * The tree is not proved here. The work runs in the offscreen document, which is not a tab and
 * outlives every one of them; this page watches the queue and reads the proof back out of
 * `chrome.storage`. The payout half is proved in the page: one circuit, about a minute.
 */

import { foldClaims } from "../prove/tree/claim"
import { ZERO_FIELD } from "../prove/tree/field"
import { payeeDomainHash } from "../prove/tree/sender"
import { streamOpen, type AttachmentProof, type PagesProof } from "../prove/attachment"
import { finalizeDestination, type Destination } from "../pay/destination"
import {
  ServiceRefused,
  ServiceUnreachable,
  fileInvoice,
  fundingRefusal,
  intentStatus,
  payInvoice,
  quotePayment,
  SERVICE_ORIGIN,
  type FundingLeg,
  type PayOutcome,
} from "../pay/service"
import { formatMinorUnits } from "../pay/money"
import type { Join } from "../pay/join"
import { payoutDestinationHash, type PayoutDestination } from "../pay/bridgeWebhook"
import {
  runPayout,
  type DeliverySource,
  type FigureSource,
  type PayoutOutcome,
  type PayoutStage,
} from "./payout"
import { readEnv, readResult, type ProofJob, type StoredProof } from "../prove/queue/store"
import { DEFAULT_PROVER_ORIGIN, readProverConfig, useServerProver } from "../prove/index"
import { behindAnother, proofLine, watchJob } from "../prove/queue/watch"
import { request, type MessageVerdict } from "../background/messages"
import type { InvoiceMethod } from "../invoice/types"
import "./pay.css"

/** Missing means the page and this script disagree about the markup, which is worth saying. */
function el(id: string): HTMLElement {
  const found = document.getElementById(id)
  if (!found) throw new Error(`pay.html has no #${id}`)
  return found
}

type Mark = "read" | "verified" | "proved"

/** The rows whose mark a proof can raise. */
const cells: {
  account: HTMLElement[]
  amount: HTMLElement | null
  source: HTMLElement | null
  sender: HTMLElement | null
} = {
  account: [],
  amount: null,
  source: null,
  sender: null,
}

async function main(): Promise<void> {
  const id = decodeURIComponent(location.hash.replace(/^#/, ""))
  if (!id) return fail("scanned", "No message.", "This page is opened from an invoice in Gmail.")

  let verdict: MessageVerdict
  try {
    verdict = await request({ type: "VERIFY_MESSAGE", id })
    if (!verdict.aligned) {
      return fail(
        "scanned",
        "This invoice cannot be paid.",
        verdict.signed ? "The signature is not the supplier's own." : verdict.reason,
      )
    }
    step("scanned", "done", `Signed by ${verdict.payeeDomain}, aligned with the sender`)
    if (!verdict.amount) return fail("extracted", "This invoice cannot be paid.", "No total read.")
    const amount = verdict.amount

    el("title").textContent = `Pay ${amount.currency} ${amount.value}`
    const sub = el("sub")
    sub.textContent = `Signed by ${verdict.payeeDomain}`
    mark(sub, "verified")

    const rows = el("rows")
    const payee = verdict.payee?.name ?? verdict.accountName ?? verdict.payeeDomain ?? ""
    add(rows, "Payee", payee, "read")
    if (verdict.reference) add(rows, "Reference", verdict.reference, "read")
    if (verdict.extraction?.dueDate) add(rows, "Due", verdict.extraction.dueDate, "read")
    // The destination the invoice's currency can reach: a GBP invoice pays its UK pair.
    const pays = paysBy(verdict)
    if (pays && "iban" in pays) cells.account = [add(rows, "Pays to", group(pays.iban), "read")]
    else if (pays && "ukAccount" in pays) {
      cells.account = [
        add(rows, "Account", pays.ukAccount.accountNumber, "read"),
        add(rows, "Sort code", pays.ukAccount.sortCode, "read"),
      ]
    } else add(rows, "Pays to", "a wallet, on claim", "read")
    // What a provider files the account under, when the document names it apart from the payee.
    const holder = verdict.accountName ?? verdict.payee?.name ?? null
    if (holder && holder !== payee) add(rows, "Account name", holder, "read")
    if (verdict.bankName) {
      add(
        rows,
        "Bank",
        verdict.bic ? `${verdict.bankName}, ${verdict.bic}` : verdict.bankName,
        "read",
      )
    }
    const address = verdict.payee?.address
    if (address) {
      add(
        rows,
        "Address",
        [
          address.streetLine1,
          address.streetLine2,
          [address.postalCode, address.city].filter(Boolean).join(" "),
        ]
          .filter(Boolean)
          .join(", "),
        "read",
      )
    }
    cells.amount = add(rows, "Amount", `${amount.currency} ${amount.value}`, "read")
    // Where the figure was read and what read it. A total lifted out of a structured invoice and
    // one guessed off a page are not the same claim.
    cells.source = add(rows, "Source", SOURCE[amount.source])
    if (verdict.extraction) {
      const { method, confidence, filename } = verdict.extraction
      add(rows, "Read by", `${METHOD[method]}, ${confidence} confidence`)
      if (filename) add(rows, "Document", filename)
    }
    if (verdict.payoutSource && verdict.payoutSource !== amount.source) {
      add(rows, "Account from", SOURCE[verdict.payoutSource])
    }
    if (verdict.signingDomain && verdict.signingDomain !== verdict.payeeDomain) {
      add(rows, "Signing key", verdict.signingDomain)
    }
    // The escrow pays only an invoice that prints its own sender; a proof raises this to proved.
    if (verdict.payeeDomain)
      cells.sender = add(rows, "Sender in invoice", `@${verdict.payeeDomain}`)
    if (verdict.extraction?.warnings.length) {
      add(rows, "Notes", verdict.extraction.warnings.join("; "))
    }
    rows.hidden = false
    step("extracted", "done", extractedLine(verdict, pays))
    showFigures(verdict)
    covers.verdict = verdict
    renderCovers()
    renderProved(verdict)
  } catch (error) {
    return fail("extracted", "Could not read this invoice.", detail(error))
  }

  // Its own try: a proving surface that fails to wire is not a message that failed to read.
  try {
    watchProof(id, verdict)
  } catch (error) {
    el("prove-status").textContent = `Proving is unavailable here: ${detail(error)}`
  }

  wirePay(id, verdict)
}

/** What the press has settled so far. A retry reruns only what did not finish. */
const run: {
  job: ProofJob | null
  proof: InvoiceProof | null
  /** Settled: the service created the payment, or there is no service in this build. */
  route: "bank" | "wallet" | "none" | null
  created: PayOutcome | null
  pressed: boolean
  payoutStarted: boolean
  /** Why the payout proof stopped, until the press is taken again. */
  payoutError: string | null
} = {
  job: null,
  proof: null,
  route: null,
  created: null,
  pressed: false,
  payoutStarted: false,
  payoutError: null,
}

const detail = (error: unknown): string => (error instanceof Error ? error.message : String(error))

const SOURCE: Record<"text" | "pdf", string> = {
  text: "the message body",
  pdf: "the attached PDF",
}

/** What the reader took out of the document, and where from. Names only what it read. */
function extractedLine(verdict: MessageVerdict, pays: PayoutDestination | null): string {
  const read = ["amount"]
  if (verdict.payee?.name ?? verdict.accountName) read.push("payee")
  if (verdict.reference) read.push("reference")
  if (pays) read.push("account")
  if (verdict.payee?.address) read.push("address")
  const sources = new Set([verdict.amount!.source, verdict.payoutSource ?? verdict.amount!.source])
  const from = [...sources].map((source) => SOURCE[source]).join(" and ")
  const list = read.join(", ")
  return `${list.charAt(0).toUpperCase()}${list.slice(1)} read from ${from}`
}

/** Three of these parse a document; the fourth guesses at one. Naming them apart is the point. */
const METHOD: Record<InvoiceMethod, string> = {
  "factur-x": "Factur-X",
  "cii-xml": "CII XML",
  "ubl-xml": "UBL XML",
  "heuristic": "Text heuristic",
}

/** Every figure the sweep found, the picked one in weight. Hidden when it found nothing. */
function showFigures(verdict: MessageVerdict): void {
  if (verdict.figures.length === 0) return
  const chips = el("figure-chips")
  chips.replaceChildren()
  for (const figure of verdict.figures) {
    const chip = document.createElement("span")
    chip.className = figure.picked ? "chip chip--picked" : "chip"
    chip.textContent = `${figure.currency} ${figure.value}`
    chips.appendChild(chip)
  }
  el("figures").hidden = false
}

/**
 * The invoice proof, wherever it is.
 *
 * Reading the invoice queues it, so a page usually opens onto a run under way. The offscreen
 * document proves it whether or not this page is still open, and this page only reads the record
 * back; that is also how a page opened after the fact reattaches to a run it never started.
 */
function watchProof(id: string, verdict: MessageVerdict): void {
  const status = el("prove-status")
  const rows = el("prove-rows")

  const again = el("prove-again") as HTMLButtonElement

  const render = async (job: ProofJob | null): Promise<void> => {
    run.job = job
    // A proof can be asked for again once one has been asked for at all, and not while it runs.
    again.hidden = job === null
    again.disabled = job !== null && job.status !== "done" && job.status !== "failed"
    if (job === null) {
      stamp(false)
      status.textContent = await ready()
      return
    }
    if (job.status !== "done") {
      stamp(false)
      status.textContent = proofLine(
        job,
        Date.now(),
        job.status === "queued" && (await behindAnother(id)),
      )
      if (job.status === "failed" && run.pressed) retry()
      return
    }

    const proof = await readResult(id)
    if (proof === null) {
      status.textContent = "The proof was dropped to save space. Pay again to prove it again."
      return
    }
    // Made before the attachment lanes ran: the queue proves it again, and this page waits.
    if (proof.attachment === undefined && verdict.amount?.source === "pdf") {
      status.textContent = "Proving the PDF"
      await request({ type: "PROVE_START", id })
      return
    }
    status.textContent = `Invoice ${lower(proofLine(job))}.`
    const summary = summarise(proof, verdict.bodyHash)
    show(rows, summary, verdict)
    raise(summary, verdict)
    stamp(true)
    covers.invoice = summary
    renderCovers()
    run.proof = summary
    maybePayout(verdict)
  }

  watchJob(id, (job) => void render(job).finally(() => renderProved(verdict)))
}

const lower = (text: string): string => text.charAt(0).toLowerCase() + text.slice(1)

/** The proof is queued, or queued again, when there is none to wait for. */
async function ensureProof(id: string): Promise<void> {
  if (run.job === null || run.job.status === "failed") await request({ type: "PROVE_START", id })
}

/** What the last proving document found where it runs. Absent until one has started once. */
async function ready(): Promise<string> {
  const env = await readEnv()
  if (env?.blocked) return `Proving cannot run in this browser: ${env.blocked}`
  return "Not proved yet."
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
  destination: Destination
  /** `invoice_dkim::payee_field` over a domain the leaves found printed after an '@', or zero. */
  senderCommit: string
  /** The PDF's stream and pages, where the body carried one and the proof ran over it. */
  attachment: AttachmentProof | null
}

/**
 * The page proof, where it ran, every seam closed and the roots fit the escrow's budget: its
 * figures are read off the signed bytes.
 */
function closedPages(proof: InvoiceProof): PagesProof | null {
  const attachment = proof.attachment
  if (!attachment || !attachment.pages.proved || attachment.pages.proof.open.length > 0) return null
  if (attachment.pages.proof.roots.length > attachment.pages.proof.budget) return null
  if (!attachment.stream.proved || streamOpen(attachment.stream.proof).length > 0) return null
  return attachment.pages.proof
}

/** The account the page proof read, reduced the way the escrow reduces it. */
const pagesDestination = (pages: PagesProof): Destination => finalizeDestination(pages.dest)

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
    // What makes this a proof about the SIGNED bytes rather than about whatever was handed over:
    // the signature covers `bh=`, and the leaves finished to this digest.
    coversSignedBody: bh === null ? false : digest === hex(bh),
    destination: finalizeDestination(claim.dest),
    senderCommit: claim.senderCommit ?? ZERO_FIELD,
    bodyDigest: digest,
    candidates: claim.candCount,
    minorUnits: claim.maxMinor,
    proofFields: proof.leaves.reduce((n, leaf) => n + leaf.proofFields.length, 0),
    totalMs: proof.totalMs,
    attachment: proof.attachment ?? null,
  }
}

/**
 * The largest figure a proof found, in the page's own wording, or null when none found one. The
 * leaves' own comes first; the page proof's stands where the leaves swept base64 and read nothing.
 */
function largestFigure(proof: InvoiceProof, verdict: MessageVerdict): string | null {
  const pages = closedPages(proof)
  const minor =
    proof.candidates > 0 ? proof.minorUnits : pages && pages.figures > 0 ? pages.largest : null
  if (minor === null) return null
  return formatMinorUnits(BigInt(minor), verdict.amount?.currency ?? "GBP")
}

/**
 * Whether the total shown is the largest figure the leaves proved.
 *
 * The claim carries the LARGEST figure the sweep found, not the payable total: choosing among the
 * figures is the escrow's scorer, which runs at deposit and not here. The two coincide on most
 * invoices, which is exactly why the page says which it has.
 */
const totalIsLargest = (proof: InvoiceProof, verdict: MessageVerdict): boolean =>
  largestFigure(proof, verdict) === `${verdict.amount?.value} ${verdict.amount?.currency}`

/** Raises the table's marks to what the leaves, and the page proof over the PDF, established. */
function raise(proof: InvoiceProof, verdict: MessageVerdict): void {
  const pages = closedPages(proof)
  const printed = destinationOf(verdict)
  const onPage =
    pages !== null && printed !== null && pagesDestination(pages).named
      ? (pagesDestination(pages) as { hash: bigint }).hash === payoutDestinationHash(printed)
      : false
  if (proof.destination.named || onPage) for (const cell of cells.account) mark(cell, "proved")
  if (cells.amount && totalIsLargest(proof, verdict)) mark(cells.amount, "proved")
  if (cells.source && pages && verdict.amount?.source === "pdf") mark(cells.source, "proved")
  if (cells.sender && namesSender(proof, verdict)) mark(cells.sender, "proved")
}

/** Whether the leaves, or the closed page proof, bound `@` and the From domain in the invoice. */
function namesSender(proof: InvoiceProof, verdict: MessageVerdict): boolean {
  if (!verdict.payeeDomain) return false
  let want: bigint
  try {
    want = payeeDomainHash(verdict.payeeDomain)
  } catch {
    return false
  }
  const onPage = closedPages(proof)?.senderCommit
  return BigInt(proof.senderCommit) === want || (onPage !== undefined && BigInt(onPage) === want)
}

/** What the leaves published, said as what it is. */
function show(list: HTMLElement, proof: InvoiceProof, verdict: MessageVerdict): void {
  list.replaceChildren()

  // Leaves that read no figures never saw the number: the sweep reads the bytes as sent, and a
  // total inside a PDF or a base64 part is not among them.
  const largest = largestFigure(proof, verdict)
  if (largest === null) {
    add(list, "Figures found", "none")
    add(
      list,
      "Why",
      verdict.amount?.source === "pdf"
        ? "The total is inside the PDF, which the proof covers but does not read."
        : "No figure with a currency mark in the signed bytes.",
    )
  } else {
    const found = proof.candidates > 0 ? proof.candidates : closedPages(proof)?.figures ?? 0
    add(list, "Figures found", String(found))
    add(list, "Largest", largest)
    // The sweep needs a currency mark, so the largest of what it found says nothing about a
    // total printed bare.
    add(
      list,
      "Total above",
      totalIsLargest(proof, verdict) ? "the largest found" : "not the largest found",
    )
  }

  // The account the PROOF read, against the account the table shows. A disagreement means the
  // payer is being offered an account no proof can be made about.
  if (proof.destination.named) {
    const printed = verdict.iban ?? (verdict.ukAccount ? "the UK account above" : null)
    add(list, "Account it read", `${proof.destination.via}, from the signed bytes`)
    add(list, "Account above", printed === null ? "none read" : "the same bytes")
  } else {
    add(list, "Account it read", proof.destination.refusal)
  }

  showAttachment(list, proof)
  add(list, "Signed bytes", `${proof.bytes}`)
  add(list, "Body digest", proof.bodyDigest)
  add(list, "Covers the signed body", proof.coversSignedBody ? "yes" : "NO, not the signed digest")
  add(list, "Proof size", `${proof.proofFields} fields`)
  el("prove-label").hidden = false
  list.hidden = false
}

/** The attachment lanes, each as what it established or why it stopped. */
function showAttachment(list: HTMLElement, proof: InvoiceProof): void {
  const attachment = proof.attachment
  if (!attachment) return
  const { stream, pages } = attachment
  if (!stream.proved) add(list, "PDF stream", stream.refusal)
  else {
    const open = streamOpen(stream.proof)
    add(
      list,
      "PDF stream",
      open.length === 0
        ? `${stream.proof.inflatedLen} bytes inflated, bound to the signed bytes`
        : `open: ${open.join(", ")}`,
    )
  }
  if (!pages.proved) add(list, "PDF pages", pages.refusal)
  else {
    const { proof: p } = pages
    add(
      list,
      "PDF pages",
      p.open.length === 0
        ? `${p.leafCount} leaf proof(s), ${p.figures} figure(s) read off the stream`
        : `open: ${p.open.join("; ")}`,
    )
    const destination = pagesDestination(p)
    add(
      list,
      "PDF account",
      destination.named ? `${destination.via}, read by the page proof` : destination.refusal,
    )
  }
}

/**
 * Proving at the service instead of in this browser: the same proof, minutes sooner, at the cost
 * of the service seeing the message. One press moves the prover config and proves this invoice
 * again through it; the run's status is watched as before.
 */
function wireServerProving(id: string): void {
  const button = el("prove-server") as HTMLButtonElement
  button.hidden = false
  void readProverConfig().then((config) => {
    if (config?.where === "remote") button.textContent = "Prove on the server again"
  })
  button.onclick = () => {
    button.disabled = true
    void (async () => {
      await useServerProver((question) => window.prompt(question, ""))
      await request({ type: "PROVE_START", id, again: true })
      el("prove-status").textContent = `Proving at ${new URL(DEFAULT_PROVER_ORIGIN).host}`
      button.textContent = "Prove on the server again"
    })()
      .catch((error: unknown) => {
        el("prove-status").textContent = `Could not start: ${detail(error)}`
      })
      .finally(() => {
        button.disabled = false
      })
  }
}

/** The same proof once more, wherever the prover config points; `watchProof` shows and gates it. */
function wireProveAgain(id: string): void {
  const button = el("prove-again") as HTMLButtonElement
  button.onclick = () => {
    button.disabled = true
    void request({ type: "PROVE_START", id, again: true })
      .then(() => {
        el("prove-status").textContent = "Proving again"
      })
      .catch((error: unknown) => {
        el("prove-status").textContent = `Could not start: ${detail(error)}`
        button.disabled = false
      })
  }
}

/**
 * The press. The service lane and the proof lane run together; the payout waits on both.
 *
 * A service that is not there is not a refusal: this build then has no deposit, and the payout is
 * proved over a delivery the page signs itself, and says so. A refusal stops the press.
 */
function wirePay(id: string, verdict: MessageVerdict): void {
  const button = el("pay-service") as HTMLButtonElement
  const status = el("pay-service-status")
  if (!verdict.amount) return

  button.hidden = false
  status.textContent = `Pays through ${new URL(SERVICE_ORIGIN).host}.`
  wireServerProving(id)
  wireProveAgain(id)

  button.onclick = () => {
    run.pressed = true
    button.disabled = true
    button.textContent = "Paying…"
    void (async () => {
      await ensureProof(id)
      if (!run.route) await payThroughService(id, verdict)
      maybePayout(verdict)
    })().catch((error: unknown) => {
      status.textContent =
        error instanceof ServiceRefused
          ? `The service refused: ${error.refusal}`
          : `Stopped: ${detail(error)}`
      retry()
    })
  }
}

/** The press can be taken again. */
function retry(): void {
  const button = el("pay-service") as HTMLButtonElement
  button.hidden = false
  button.disabled = false
  button.textContent = "Try again"
}

/** Nothing left for the press to do. */
function settle(): void {
  ;(el("pay-service") as HTMLButtonElement).hidden = true
}

/**
 * File the message, quote it, pay at the quoted ceiling, and show what came back. On the wallet
 * route that is the zk.money link; on the bank route it is the deposit the escrow funds.
 */
async function payThroughService(id: string, verdict: MessageVerdict): Promise<void> {
  const status = el("pay-service-status")
  const rows = el("pay-service-rows")
  const amount = verdict.amount!
  rows.replaceChildren()
  rows.hidden = true
  el("pay-service-label").hidden = true
  el("pay-service-link").hidden = true
  const say = (line: string) => {
    status.textContent = line
    step("created", "active", line)
  }

  try {
    say("Reading the message")
    const raw = await request({ type: "RAW_MESSAGE", id })

    say("Filing with the service")
    const filed = await fileInvoice({
      messageId: id,
      raw: raw.base64,
      extraction: {
        amount: { value: amount.value, currency: amount.currency },
        ...(verdict.reference ? { reference: verdict.reference } : {}),
        ...(verdict.iban ? { iban: verdict.iban } : {}),
        ...(verdict.ukAccount ? { ukAccount: verdict.ukAccount } : {}),
        // The block names its holder, or the payee over it is the holder.
        ...(verdict.accountName ?? verdict.payee?.name
          ? { accountName: verdict.accountName ?? verdict.payee!.name }
          : {}),
        ...(verdict.payee?.address ? { address: verdict.payee.address } : {}),
        // The holder's kind is known only where the payee's own name is the holder.
        ...(!verdict.accountName && verdict.payee ? { accountOwnerType: verdict.payee.kind } : {}),
        ...(verdict.bankName ? { bankName: verdict.bankName } : {}),
        ...(verdict.bic ? { bic: verdict.bic } : {}),
      },
    })

    say("Quoting")
    const quote = await quotePayment({
      messageId: id,
      invoiced: { value: amount.value, currency: amount.currency },
    })

    say(`Creating the payment, up to ${quote.debit.maxDisplay}`)
    const created = await payInvoice({
      messageId: id,
      invoiced: { value: amount.value, currency: amount.currency },
      approvedMaxInput: quote.debit.max,
    })

    run.created = created
    run.route = created.route === "bank" ? "bank" : "wallet"
    if (created.deposit) {
      status.textContent = "Transfer created, nothing sent yet."
      step("created", "done", transferLine(created))
    } else {
      status.textContent = "Escrow opened."
      step("created", "done", escrowLine(created))
      // The service's own deposit funds the escrow in one tx, answered with the link.
      if (created.txHash) step("funded", "done", `Escrow funded, tx ${created.txHash}`)
      else step("funded", "active", "Escrow opened, deposit tx not reported")
    }
    showServicePayment(rows, filed.inserted, quote, created)
  } catch (error) {
    if (error instanceof ServiceRefused) {
      // The funding leg refused: the transfer exists at Bridge and waits for funds, and nothing
      // moved. What an operator needs to fund it by hand, in its own rows.
      const refused = fundingRefusal(error)
      if (refused) {
        add(rows, "Transfer", refused.transferId)
        add(rows, "Deposit address", refused.toAddress)
        add(rows, "Fund by hand", refused.amount ?? "the transfer's own amount, at Bridge")
        step("created", "done", "Transfer created, nothing sent yet")
        step("funded", "failed", `Not funded: transfer ${refused.transferId} waits at Bridge`)
      } else {
        if (error.details) add(rows, "Details", JSON.stringify(error.details))
        step("created", "failed", `The service refused: ${error.refusal}`)
      }
      if (rows.childElementCount > 0) {
        el("pay-service-label").hidden = false
        rows.hidden = false
      }
      throw error
    }
    if (!(error instanceof ServiceUnreachable)) {
      step("created", "failed", `Stopped: ${detail(error)}`)
      throw error
    }
    // A dev build without the service. The proofs go on; how to start it waits under Details.
    const host = new URL(error.origin).host
    status.textContent = `No invoice service at ${host}.`
    step("created", "skipped", `No invoice service at ${host}, nothing created`)
    step("funded", "skipped", "Nothing to fund, no payment was created")
    add(
      rows,
      "Start it",
      "cd packages/backend/invoice-scanner && pnpm db:up && pnpm db:migrate && pnpm start",
    )
    el("pay-service-label").hidden = false
    rows.hidden = false
    run.route = "none"
  }
  if (run.route === "wallet") settle()
}

/** The provider's figures for a transfer that exists and has moved nothing. */
function transferLine(created: PayOutcome): string {
  const deposit = created.deposit!
  const rate = deposit.exchangeRate ?? created.exchangeRate
  return (
    `Transfer created, nothing sent yet. ${deposit.amount} ${deposit.currency.toUpperCase()} to ` +
    `fund, ${deposit.invoiced.amount} ${deposit.invoiced.currency} to the payee` +
    (rate ? `, rate ${rate}` : "")
  )
}

/** The escrow, and the link the supplier opens. */
function escrowLine(created: PayOutcome): Node[] {
  if (!created.claim) return [document.createTextNode("Escrow opened")]
  const anchor = document.createElement("a")
  anchor.href = created.claim.walletUrl
  anchor.target = "_blank"
  anchor.rel = "noreferrer"
  anchor.textContent = "claim link"
  return [document.createTextNode("Escrow opened, "), anchor]
}

/** What the service did. */
function showServicePayment(
  list: HTMLElement,
  inserted: boolean,
  quote: PayOutcome,
  created: PayOutcome,
): void {
  add(list, "Filed", inserted ? "new" : "already on file")
  add(list, "Evidence", quote.evidence === "proven" ? "a proof binds the total" : "total as read")
  add(
    list,
    "Payee",
    `${created.payee.domain}, ${
      created.payee.firstTime ? "first payment" : `${created.payee.timesPaid} payments before`
    }`,
  )
  // On the bank route the quote was an estimate; the debit is what the provider answered.
  if (created.deposit) {
    add(
      list,
      "Debit",
      `${created.debit.quotedDisplay} ${
        created.debit.token?.symbol ?? created.deposit.currency.toUpperCase()
      }`,
    )
    add(list, "Quoted", `${quote.debit.quotedDisplay}, up to ${quote.debit.maxDisplay}`)
  } else add(list, "Debit", `${quote.debit.quotedDisplay}, up to ${quote.debit.maxDisplay}`)
  add(list, "Route", created.route === "bank" ? "bank" : "wallet, the supplier claims")
  add(list, "Intent", created.intentId)
  add(list, "State", created.state)
  if (created.deposit) {
    const { deposit } = created
    add(list, "Transfer", deposit.transferId)
    add(list, "Fund", `${deposit.amount} ${deposit.currency} on ${deposit.chain}`)
    add(
      list,
      "Receives",
      `${deposit.invoiced.amount} ${deposit.invoiced.currency}` +
        (deposit.exchangeRate ? ` at ${deposit.exchangeRate}` : ""),
    )
    add(list, "Deposit address", deposit.toAddress)
    add(list, "Pays", `${deposit.payout.accountName}, ${deposit.payout.account}`)
    add(
      list,
      "Holder check",
      deposit.payout.matchLevel === "unverified"
        ? "not offered by the provider on this rail"
        : deposit.payout.matchLevel,
    )
  }
  if (created.funding) watchFunding(list, created)
  if (created.accountChanged) {
    add(
      list,
      "Account changed",
      `was ${created.accountChanged.from.join(", ")}, now ${created.accountChanged.to}`,
    )
  }
  if (created.txHash) add(list, "Escrow deposit tx", created.txHash)
  el("pay-service-label").hidden = false
  list.hidden = false

  // The zk.money link is what a supplier opens. On the bank route there is none, by design.
  if (created.claim) {
    const link = el("pay-service-link")
    const url = el("pay-service-url")
    url.textContent = created.claim.walletUrl
    ;(el("pay-service-copy") as HTMLButtonElement).onclick = () => {
      void navigator.clipboard.writeText(created.claim!.walletUrl).then(() => {
        el("pay-service-copy").textContent = "Copied"
      })
    }
    link.hidden = false
  } else {
    add(list, "Link", "none, a bank payout has nothing to claim")
  }
}

/**
 * The largest figure a proof on the invoice side published, and which proof, or null when neither
 * read one. The leaves' own comes first; the page proof's stands where the leaves swept base64.
 */
function provenFigure(proof: InvoiceProof): { minorUnits: bigint; by: FigureSource } | null {
  if (proof.candidates > 0) return { minorUnits: BigInt(proof.minorUnits), by: "the leaves" }
  const pages = closedPages(proof)
  if (pages && pages.figures > 0) return { minorUnits: BigInt(pages.largest), by: "the page proof" }
  return null
}

/**
 * The funding leg: the L2 burn towards the deposit address, the withdrawal, and the L1 delivery it
 * waits on.
 *
 * The burn is answered at once; the release is asynchronous, so the delivery starts pending and
 * the intent is polled until its state is `funded`. A poll that fails is retried on the next tick
 * rather than reported: the burn has happened either way, and the page says what the service last
 * said.
 */
function watchFunding(list: HTMLElement, created: PayOutcome): void {
  const funding = created.funding!
  const symbol = funding.token?.symbol ?? created.deposit?.currency.toUpperCase() ?? ""
  add(list, "Funding tx", funding.l2TxHash)
  add(list, "Burned", `${funding.burned}, lands ${funding.baseUnits}`)
  add(list, "Withdrawal", funding.withdrawalId)
  const delivery = add(list, "Delivery", landed(created.state, funding) ?? "pending")

  const settled = (state: string, leg: FundingLeg): boolean => {
    const line = landed(state, leg)
    if (!line) return false
    delivery.textContent = line
    const funded = `Funded: ${leg.amount} ${symbol} landed on ${leg.toAddress}`
    el("pay-service-status").textContent = funded
    step("funded", "done", funded)
    return true
  }
  if (settled(created.state, funding)) return
  step("funded", "active", `Burned towards ${funding.toAddress}, waiting on L1`)

  const poll = async (): Promise<void> => {
    try {
      const status = await intentStatus(created.intentId)
      if (settled(status.state, status.funding)) return
      delivery.textContent = `pending, ${status.funding.state}`
    } catch (error) {
      delivery.textContent = `pending, last poll failed: ${detail(error)}`
    }
    setTimeout(() => void poll(), FUNDING_POLL_MS)
  }
  setTimeout(() => void poll(), FUNDING_POLL_MS)
}

const FUNDING_POLL_MS = 4_000

/** The delivery row once the intent is funded, or null while it is not. */
function landed(state: string, funding: FundingLeg): string | null {
  if (state !== "funded" || !funding.l1) return null
  return (
    `landed, address holds ${funding.l1.balance}` +
    (funding.l1.txHash ? `, L1 ${funding.l1.txHash}` : "")
  )
}

/**
 * The payout half, once the service has answered and the leaves have landed.
 *
 * It needs a bank account on the invoice, IBAN or UK pair, because the commitment binds one. The
 * account and the figure it joins on are the proofs' own where they published them, and the
 * printed ones where they did not; the rows say which, because the two are not the same claim.
 *
 * A wallet payment has no deposit and nothing for Bridge to sign, so there is no payout to prove.
 */
function maybePayout(verdict: MessageVerdict): void {
  renderProved(verdict)
  if (run.route === null || run.route === "wallet" || !run.proof || run.payoutStarted) return
  const proof = run.proof
  const status = el("payout-status")
  const rows = el("payout-rows")

  const destination = destinationOf(verdict)
  if (!destination || !verdict.amount) {
    status.textContent = destination
      ? "No total on the invoice."
      : "No bank account on the invoice, so no payout to prove."
    settle()
    return
  }
  const amount = verdict.amount
  run.payoutStarted = true
  run.payoutError = null
  renderProved(verdict)
  settle()

  // A bank payment through the service and a sink to read it from make the delivery Bridge's.
  // Anything less, and the page signs one itself and says so.
  const source = deliverySource()
  el("standin").hidden = source.kind === "sink"

  const started = Date.now()
  let stage = "Starting the payout"
  const say = () => {
    status.textContent = `${stage}, ${((Date.now() - started) / 1000).toFixed(0)}s`
  }
  // The prove step runs in bb.js's workers, so a second hand keeps moving through it. Solving the
  // witness does not, which is why each stage is named before it takes the thread.
  const ticking = setInterval(say, 1000)

  void runPayout(
    {
      destination,
      amount: amount.value,
      currency: amount.currency,
      provenIbanHash: proof.destination.named ? proof.destination.hash : null,
      provenFigure: provenFigure(proof),
      source,
      ...(PINNED_THREADS !== undefined ? { threads: PINNED_THREADS } : {}),
    },
    async (next) => {
      stage = STAGES[next]
      say()
      await paint()
    },
  ).then(
    (result) => {
      clearInterval(ticking)
      status.textContent = `Payout proved in ${(result.totalMs / 1000).toFixed(
        1,
      )}s, entirely in this browser.`
      showPayout(rows, result)
      covers.payout = result
      renderCovers()
      renderProved(verdict)
    },
    (error: unknown) => {
      clearInterval(ticking)
      status.textContent = `The payout proof stopped: ${detail(error)}`
      run.payoutStarted = false
      run.payoutError = detail(error)
      renderProved(verdict)
      retry()
    },
  )
}

/**
 * The account the invoice's currency can reach, where it printed both: a GBP invoice pays its UK
 * pair, since SEPA carries no pounds, and anything else pays the IBAN. Mirrors mail-core's
 * `preferredDestination`.
 */
function paysBy(verdict: MessageVerdict): PayoutDestination | null {
  const iban = verdict.iban ? { iban: verdict.iban } : null
  const pair = verdict.ukAccount ? { ukAccount: verdict.ukAccount } : null
  return verdict.amount?.currency === "GBP" ? pair ?? iban : iban ?? pair
}

const destinationOf = paysBy

/**
 * Where a real delivery would come from. Both are build-time: the sink is a demo box behind a
 * tunnel, and Bridge's key is registered, not fetched.
 */
const SINK_URL = (import.meta.env.VITE_BRIDGE_SINK_URL as string | undefined)?.replace(/\/+$/, "")
const BRIDGE_KEY_PEM = import.meta.env.VITE_BRIDGE_WEBHOOK_PUBLIC_KEY as string | undefined

function deliverySource(): DeliverySource {
  const deposit = run.created?.deposit
  if (run.created && deposit && SINK_URL && BRIDGE_KEY_PEM) {
    return {
      kind: "sink",
      sinkUrl: SINK_URL,
      transferId: deposit.transferId,
      intentId: run.created.intentId,
      publicKeyPem: BRIDGE_KEY_PEM.replace(/\\n/g, "\n"),
    }
  }
  return { kind: "stand-in" }
}

/** Pins bb.js's pool the way `prove.html?threads=` does, so a measurement is comparable. */
const PINNED_THREADS = Number(new URLSearchParams(location.search).get("threads")) || undefined

const STAGES: Record<PayoutStage, string> = {
  signing: "Signing a stand-in delivery",
  polling: "Waiting for the delivery",
  reading: "Reading the delivery",
  loading: "Loading the payout circuit",
  executing: "Solving the payout witness",
  proving: "Proving the payout",
  verifying: "Verifying the payout",
}

/** One frame, so a status written before a blocking stage is on screen when it starts. */
const paint = (): Promise<void> =>
  new Promise((resolve) => requestAnimationFrame(() => setTimeout(resolve, 0)))

/** The order `join` checks in. Past the one that disagreed, nothing was compared. */
const JOINED = ["account", "reference", "amount", "currency"] as const

function joined(verdict: Join, field: (typeof JOINED)[number]): string {
  if (verdict.agrees) return "agrees"
  if (verdict.on === field) {
    return `DISAGREES: the invoice says ${verdict.invoice}, the payout says ${verdict.payout}`
  }
  return JOINED.indexOf(field) > JOINED.indexOf(verdict.on)
    ? `not compared: the ${verdict.on} disagreed first`
    : "agrees"
}

const asHex = (value: bigint): string => `0x${value.toString(16)}`

const secs = (ms: number): string => `${(ms / 1000).toFixed(1)}s`

/** What the payout proof publishes, and the four values it is held against. */
function showPayout(list: HTMLElement, result: PayoutOutcome): void {
  const { proof, invoice } = result
  list.replaceChildren()

  // First, and in these words, because everything under it reads as evidence about a provider
  // otherwise.
  if (result.signedBy === "Bridge") {
    add(list, "Delivery", `signed by Bridge, transfer ${result.transferId}`)
    add(list, "Its key", `${asHex(proof.bridgeKeyHash)}, Bridge's bridge_key_hash`)
    add(list, "Intent", result.intentId)
  } else {
    add(list, "Delivery", "SIGNED HERE, NOT BY BRIDGE")
    add(list, "Its key", `${asHex(proof.bridgeKeyHash)}, this browser's own bridge_key_hash`)
    add(list, "Intent", `${result.intentId}, minted here`)
  }
  // Not an identifier for this payment: a provider reissues an address once its transfer expires,
  // and the escrow nullifies the hash, so the second one to arrive is refused.
  add(list, "Deposit address", result.depositAddress)
  add(list, "Deposit hash", asHex(proof.depositAddressHash))
  add(list, "Pays account", asHex(proof.ibanHash))
  add(
    list,
    "Invoice account",
    invoice.accountProven
      ? `${asHex(invoice.ibanHash)}, published by the leaves`
      : `${asHex(invoice.ibanHash)}, hashed here from the printed account`,
  )
  add(list, "Commitment", asHex(proof.commitment))
  // The payee's side of the transfer, read out of the signed bytes. Under a fixed output it is
  // what the payee receives whatever funded it.
  add(
    list,
    "Pays amount",
    `${formatMinorUnits(
      proof.destinationMinor,
      proof.destinationCurrency,
    )}, published by the payout proof`,
  )
  add(
    list,
    "Invoice amount",
    `${formatMinorUnits(invoice.minorUnits, invoice.currency)}, ${
      invoice.figureProvenBy
        ? `published by ${invoice.figureProvenBy}`
        : "read here from the invoice"
    }`,
  )
  add(
    list,
    "Invoice currency",
    `${invoice.currency}, read here; the escrow publishes it at deposit`,
  )

  add(list, "Account", joined(result.join, "account"))
  add(list, "Reference", joined(result.join, "reference"))
  add(list, "Amount", joined(result.join, "amount"))
  add(list, "Currency", joined(result.join, "currency"))
  el("payout-label").hidden = false
  add(
    list,
    "Timing",
    `execute ${secs(proof.executeMs)}, prove ${secs(proof.proveMs)}, verify ${secs(
      proof.verifyMs,
    )}`,
  )
  list.hidden = false
}

/** What is on screen. The covers list is rendered from this and from nothing else. */
const covers: {
  verdict: MessageVerdict | null
  invoice: InvoiceProof | null
  payout: PayoutOutcome | null
} = { verdict: null, invoice: null, payout: null }

/**
 * What the proofs on screen established, and what they did not.
 *
 * Every line is derived from a proof's own output or from its absence, so the list cannot claim a
 * thing no proof on this page made. A filled marker is something proved here; a hollow one is
 * something read, checked elsewhere, or not made at all.
 */
function renderCovers(): void {
  const list = el("covers")
  list.replaceChildren()
  const { verdict, invoice, payout } = covers
  const yes = (head: string, rest: string) => item(list, head, rest, true)
  const not = (head: string, rest: string) => item(list, head, rest, false)
  if (!verdict) return

  const fromPdf = verdict.amount?.source === "pdf"
  const accountFromPdf = verdict.payoutSource === "pdf"

  if (!invoice) {
    not("Nothing is proved yet.", "Everything above is read in this browser.")
  } else {
    if (invoice.coversSignedBody) {
      yes("The signed body.", "The proof ends at the body hash the signature covers.")
    } else {
      not("Not the signed body.", "The proof's digest is not the one the signature covers.")
    }

    const pages = closedPages(invoice)
    if (invoice.candidates > 0) {
      yes("The figures it found, and the largest.", "Proved over the signed bytes.")
      not("Not which figure is the total.", "The escrow scores the set at deposit, not here.")
      not("Not every figure.", "A total printed without a currency mark is missing from the set.")
    } else if (pages && pages.figures > 0) {
      yes(
        "The figures on the PDF's page, and the largest.",
        "Read by the page proof off the stream the inflate proof bound to the signed bytes.",
      )
      not("Not which figure is the total.", "The escrow scores the set at deposit, not here.")
    } else if (fromPdf && invoice.attachment) {
      not("Not the total.", "The PDF's proof did not close: see the details.")
    } else if (fromPdf) {
      not("Not the total.", "It is inside the PDF, which this proof covers but does not read.")
    } else {
      not("Not the total.", "No figure with a currency mark in the signed bytes.")
    }

    const onPage = pages ? pagesDestination(pages) : null
    if (invoice.destination.named) {
      yes("The account the signed bytes name.", "Reduced the way the escrow reduces it.")
    } else if (onPage?.named) {
      yes(
        "The account the PDF names.",
        "Read by the page proof, reduced the way the escrow reduces it.",
      )
    } else if (accountFromPdf && invoice.attachment) {
      not("Not the account.", onPage ? onPage.refusal : "The PDF's proof did not close.")
    } else if (accountFromPdf) {
      not("Not the account.", "It is inside the PDF, which this proof covers but does not read.")
    } else {
      not("Not the account.", `The leaves published none: ${invoice.destination.refusal}.`)
    }
  }

  not("Not the supplier's signature here.", "Checked in this browser now, proved at deposit.")

  if (payout) {
    if (payout.signedBy === "Bridge") {
      yes(
        "That Bridge bound the deposit address to the committed account.",
        "The signature is checked inside the payout proof.",
      )
    } else {
      yes(
        "That a signed delivery binds the deposit address to the committed account.",
        "The signature is checked inside the payout proof.",
      )
      not("Not that Bridge signed anything.", "This build signs the delivery with its own key.")
    }
    yes(
      "What the payee receives.",
      `${formatMinorUnits(
        payout.proof.destinationMinor,
        payout.proof.destinationCurrency,
      )}, read out of the signed destination inside the payout proof.`,
    )
    const { join: verdict, invoice: side } = payout
    const disagreed = (on: (typeof JOINED)[number]) =>
      !verdict.agrees && JOINED.indexOf(verdict.on) <= JOINED.indexOf(on)
    if (!verdict.agrees) {
      not(
        `Not agreement on the ${verdict.on}.`,
        `The invoice says ${verdict.invoice}, the payout says ${verdict.payout}.`,
      )
    }
    if (!disagreed("account")) {
      if (side.accountProven) {
        yes("That both proofs name one account.", "The payout's account hash is the leaves' own.")
      } else {
        not(
          "Not that the account matches the invoice's proof.",
          "The leaves published no account, so the payout was held against the one read here.",
        )
      }
    }
    if (!disagreed("amount")) {
      if (side.figureProvenBy) {
        yes(
          "That the payout pays the figure the invoice's proof found.",
          `The payout's amount is the largest figure ${side.figureProvenBy} published.`,
        )
      } else {
        not(
          "Not that the amount matches the invoice's proof.",
          "No proof read a figure, so the payout was held against the total read here.",
        )
      }
    }
    if (!disagreed("currency")) {
      yes(
        "That the payout pays in the currency the invoice reads.",
        "The payout's currency is proved; the invoice's is read here and published at deposit.",
      )
    }
  } else if (invoice) {
    not("Not the payout.", "No payout proof yet.")
  }

  not("Not the deposit.", "That needs the escrow, which this page does not run.")
}

function item(list: HTMLElement, head: string, rest: string, proved: boolean): void {
  const li = document.createElement("li")
  if (!proved) li.className = "not"
  const strong = document.createElement("strong")
  strong.textContent = head
  li.append(strong, ` ${rest}`)
  list.appendChild(li)
}

/** The details' own stamp. A section labelled "Proved" before a proof lands is a lie on screen. */
function stamp(proved: boolean): void {
  const mark = el("proof-stamp")
  mark.className = proved ? "stamp stamp--proved" : "stamp stamp--read"
  mark.textContent = proved ? "Proved" : "Not proved"
}

type Step = "scanned" | "extracted" | "created" | "proved" | "funded"
type StepState = "pending" | "active" | "done" | "failed" | "skipped"

/** One step of the stepper: its state, and the line under it. The line says only what happened. */
function step(name: Step, state: StepState, line: string | Node[] = ""): void {
  const li = el(`step-${name}`)
  li.dataset.state = state
  li.querySelector(".step-line")!.replaceChildren(...(typeof line === "string" ? [line] : line))
}

type LaneState = "proved" | "running" | "pending" | "stopped" | "off"
interface Lane {
  state: LaneState
  text: string
  /** Why, where the word alone does not say. Shown on hover. */
  why?: string
}

/**
 * The Proved step: the email, the PDF and the deposit, each from the data the details are drawn
 * from. Done once every proof on offer has landed; failed the moment one stops.
 */
function renderProved(verdict: MessageVerdict): void {
  const lanes: [string, Lane][] = [
    ["Email", emailLane()],
    ["PDF", pdfLane(verdict)],
    ["Deposit", depositLane(verdict)],
  ]
  const states = lanes.map(([, lane]) => lane.state)
  const has = (state: LaneState) => states.includes(state)
  const state: StepState = has("stopped")
    ? "failed"
    : has("running") || (has("proved") && has("pending"))
    ? "active"
    : has("pending")
    ? "pending"
    : has("proved")
    ? "done"
    : "skipped"
  step(
    "proved",
    state,
    lanes.map(([name, lane]) => {
      const span = document.createElement("span")
      span.className = "lane"
      span.dataset.lane = lane.state
      span.textContent = `${name} ${lane.text}`
      if (lane.why) span.title = lane.why
      return span
    }),
  )
}

const OFF = (why: string): Lane => ({ state: "off", text: "not offered", why })

/** The queue's word on the invoice proof, for the lanes it carries. */
function jobLane(): Lane {
  const job = run.job
  if (job?.status === "failed") return { state: "stopped", text: "stopped", why: job.error ?? "" }
  if (job && job.status !== "done") return { state: "running", text: "proving" }
  return { state: "pending", text: "pending" }
}

function emailLane(): Lane {
  if (!run.proof) return jobLane()
  return run.proof.coversSignedBody
    ? { state: "proved", text: "proved" }
    : { state: "stopped", text: "not the signed body" }
}

function pdfLane(verdict: MessageVerdict): Lane {
  if (verdict.amount?.source !== "pdf" && verdict.payoutSource !== "pdf") {
    return OFF("No PDF on this invoice.")
  }
  if (!run.proof) return jobLane()
  if (!run.proof.attachment) return OFF("The proof did not run over the PDF.")
  return closedPages(run.proof)
    ? { state: "proved", text: "proved" }
    : { state: "stopped", text: "did not close", why: "See the details." }
}

function depositLane(verdict: MessageVerdict): Lane {
  if (run.route === "wallet") return OFF("A wallet payment has no deposit.")
  if (!destinationOf(verdict)) return OFF("No bank account on the invoice.")
  const payout = covers.payout
  if (payout) {
    return payout.signedBy === "Bridge"
      ? { state: "proved", text: "proved" }
      : { state: "proved", text: "proved, stand-in delivery" }
  }
  if (run.payoutError) return { state: "stopped", text: "stopped", why: run.payoutError }
  if (run.payoutStarted) return { state: "running", text: "proving" }
  return { state: "pending", text: "pending" }
}

function fail(at: Step, title: string, detail: string): void {
  document.body.dataset.state = "failed"
  step(at, "failed", detail)
  el("title").textContent = title
  el("sub").textContent = detail
}

/** One row. The mark, when given, is the value cell's own and carries no text of its own. */
function add(list: HTMLElement, label: string, value: string, kind?: Mark): HTMLElement {
  const dt = document.createElement("dt")
  dt.textContent = label
  const dd = document.createElement("dd")
  dd.textContent = value
  if (/^(0x)?[0-9a-f]{40,}$/.test(value)) dd.className = "hex"
  if (kind) mark(dd, kind)
  list.append(dt, dd)
  return dd
}

function mark(cell: HTMLElement, kind: Mark): void {
  let span = cell.querySelector<HTMLElement>(".mark")
  if (!span) {
    span = document.createElement("span")
    span.className = "mark"
    span.setAttribute("role", "img")
    cell.appendChild(span)
  }
  span.dataset.mark = kind
  span.setAttribute("aria-label", kind)
}

/** Groups of four, the way a human checks an account against a bank statement. */
const group = (iban: string): string => iban.replace(/(.{4})(?=.)/g, "$1 ")

void main()
