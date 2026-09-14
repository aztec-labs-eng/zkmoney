/**
 * The payment page, opened from the card's Pay button.
 *
 * It re-verifies rather than taking anything from the card: only the message id crosses, and an id
 * is not content.
 *
 * The proof is the source of what is paid. The reader's figures are shown first, marked as read;
 * once the invoice proof closes, the escrow's own pick over its candidate records and the account
 * its destination state reduces to are held against them, and every row says which it has. A press
 * waits for that proof, creates the payment through the service for the proved figures alone,
 * proves the payout over the deposit the service created, and hands the wallet the proved figures
 * beside the proof material. A figure the reader saw and the proof did not is never paid.
 *
 * The stepper is the status. The score and the table's marks come from one set of checks
 * (`confidence.ts`), so they cannot disagree.
 *
 * The invoice proof runs in the offscreen document, which outlives this tab; the page reads it back
 * out of `chrome.storage`. The payout proof runs here: one circuit, about a minute.
 */

import { foldClaims } from "../prove/tree/claim"
import { readBoundClaim } from "../prove/tree/bound"
import { payeeDomainHash } from "../prove/tree/sender"
import { attachmentOpen, type AttachmentProof, type PagesProof } from "../prove/attachment"
import { decodeBody } from "../prove/offscreen/protocol"
import {
  deliveriesSource,
  ServiceRefused,
  ServiceUnreachable,
  SERVICE_ORIGIN,
  fileInvoice,
  fundingRefusal,
  intentStatus,
  transferStatus,
  payInvoice,
  quotePayment,
  type FundingLeg,
  type InvoiceProofBody,
  type PayOutcome,
} from "../pay/service"
import { keepLocalHandoff, localHandoffStatus } from "../pay/localHandoff"
import { prepareHandoffTransfer, TransferExpired } from "../pay/handoff"
import { legacyInvoiceProof } from "../pay/legacyInvoiceProof"
import { pdfProofOpen } from "../pay/pdfProof"
import { provedFigures, type SettledFigures } from "../pay/proved"
import { browserInvoiceWitness } from "../pay/invoiceWitness"
import { clientHandoffUrl, onWallet, readWalletOrigin, type ClientHandoffLink } from "../pay/handoffLink"
import { formatMinorUnits, toMinorUnits } from "../pay/money"
import {
  describeNetwork,
  readNetwork,
  writeNetwork,
  SANDBOX_NODE_URL,
  type NetworkName,
} from "../pay/network"
import { payoutDestinationHash, type PayoutDestination } from "../pay/bridgeWebhook"
import {
  runPayout,
  type DeliverySource,
  type PayoutOutcome,
  type PayoutStage,
  type ProvedInvoice,
} from "./payout"
import {
  needsProofRefresh,
  PDF_PROOF_REVISION,
  readEnv,
  readResult,
  type ProofJob,
  type StoredProof,
} from "../prove/queue/store"
import { CONFIG_KEY, readProverConfig, type ProverConfig } from "../prove/index"
import { behindAnother, proofLine, watchJob } from "../prove/queue/watch"
import { request, type MessageVerdict } from "../background/messages"
import {
  checks,
  confidence,
  missingLine,
  type Check,
  type CheckName,
  type CheckState,
  type Evidence,
  type Settled,
} from "./confidence"
import "./pay.css"

/** Missing means the page and this script disagree about the markup, which is worth saying. */
function el(id: string): HTMLElement {
  const found = document.getElementById(id)
  if (!found) throw new Error(`pay.html has no #${id}`)
  return found
}

const why = (error: unknown): string => (error instanceof Error ? error.message : String(error))

/** What the press has settled so far. A retry reruns only what did not finish. */
const run: {
  job: ProofJob | null
  proof: InvoiceProof | null
  /** Settled: the service created the payment, or there is no service in this build. */
  route: "bank" | "wallet" | "none" | null
  created: PayOutcome | null
  pressed: boolean
  /** A payment request is in flight; a proof update must not enable a duplicate press. */
  paying: boolean
  payoutStarted: boolean
  /** Why the payout proof stopped, until the press is taken again. */
  payoutError: string | null
  payout: PayoutOutcome | null
  source: DeliverySource["kind"] | null
  /** The message as Gmail delivered it: the invoice proof is sent beside it. */
  raw: string | null
  /** The local capability the wallet reads the complete proof package through. */
  handed: ClientHandoffLink | null
  /** The link the payer's wallet opens. */
  linkUrl: string | null
} = {
  job: null,
  proof: null,
  route: null,
  created: null,
  pressed: false,
  paying: false,
  payoutStarted: false,
  payoutError: null,
  payout: null,
  source: null,
  raw: null,
  handed: null,
  linkUrl: null,
}

/** The verdict the page is showing, for the parts of the status that run without one in hand. */
let shown: MessageVerdict | null = null

/** The table cells each check marks. */
const cells: Partial<Record<CheckName, HTMLElement[]>> = {}

async function main(): Promise<void> {
  const id = decodeURIComponent(location.hash.replace(/^#/, ""))
  if (!id) return fail("scanned", "No message", "Open this page from an invoice in Gmail")

  let verdict: MessageVerdict
  try {
    verdict = await request({ type: "VERIFY_MESSAGE", id })
    if (!verdict.aligned) {
      return fail(
        "scanned",
        "This invoice cannot be paid",
        verdict.signed ? "Signature is not the sender's own" : verdict.reason,
      )
    }
    step("scanned", "done", "Signature verified")
    if (!verdict.amount) return fail("extracted", "This invoice cannot be paid", "No total read")
    shown = verdict
    showInvoice(verdict)
    step("extracted", "done", extractedLine(verdict))
    render(verdict)
  } catch (error) {
    return fail("extracted", "Could not read this invoice", why(error))
  }

  // Its own try: a proving surface that fails to wire is not a message that failed to read.
  try {
    if (verdict.provability?.level === "none") {
      proofUnavailable =
        verdict.provability.reasons.join("; ") ||
        "this invoice is outside the supported proof profile"
      invoiceLane("stopped", `Invoice proof unavailable: ${proofUnavailable}`)
      render(verdict)
      // The reading may have changed, or the setting; a repeat refusal costs nothing.
      ;(el("prove-again") as HTMLButtonElement).hidden = false
    } else watchProof(id, verdict)
  } catch (error) {
    invoiceLane("stopped", `Invoice proof stopped: ${why(error)}`)
    renderProvedStep()
  }

  wireNetwork()
  wirePay(id, verdict)
}

function showInvoice(verdict: MessageVerdict): void {
  const amount = verdict.amount!
  const payee = verdict.payee?.name ?? verdict.accountName ?? verdict.payeeDomain ?? ""
  // Who is paid, then how much.
  el("title").textContent = payee || "Invoice"
  el("amount").textContent = `${amount.currency} ${amount.value}`

  const rows = el("rows")
  cells.signature = [row(rows, "Signed by", verdict.payeeDomain ?? "")]
  // The escrow pays only an invoice that prints its own sender.
  if (verdict.payeeDomain)
    cells.sender = [row(rows, "Sender on invoice", `@${verdict.payeeDomain}`)]
  row(rows, "Payee", payee, "read")
  const pays = destinationOf(verdict)
  if (pays && "iban" in pays) cells.account = [row(rows, "Pays to", group(pays.iban))]
  else if (pays) {
    cells.account = [
      row(rows, "Account", pays.ukAccount.accountNumber),
      row(rows, "Sort code", pays.ukAccount.sortCode),
    ]
  } else row(rows, "Pays to", "Wallet, on claim")
  if (verdict.accountName && verdict.accountName !== payee) {
    row(rows, "Account name", verdict.accountName, "read")
  }
  cells.amount = [row(rows, "Amount", amount.value)]
  cells.currency = [row(rows, "Currency", amount.currency)]
  if (verdict.reference) row(rows, "Reference", verdict.reference, "read")
  if (verdict.extraction?.dueDate) row(rows, "Due", verdict.extraction.dueDate, "read")
  if (pays) cells.payout = [row(rows, "Payout", "")]
  rows.hidden = false
}

function extractedLine(verdict: MessageVerdict): string {
  const from = new Set([verdict.amount!.source, verdict.payoutSource ?? verdict.amount!.source])
  if (from.size === 2) return "From the email body and PDF"
  return from.has("pdf") ? "From the attached PDF" : "From the email body"
}

// ---- the score ----------------------------------------------------------------------------------

const MARK: Record<CheckState, Mark> = {
  proved: "proved",
  verified: "verified",
  read: "read",
  pending: "pending",
  standin: "stand-in",
  failed: "failed",
  absent: "absent",
}

/** The score, the missing lines, the table's marks and the Proved step, from one set of checks. */
function render(verdict: MessageVerdict): void {
  const evidence = evidenceOf(verdict)
  const set = checks(evidence)
  const { score } = confidence(set)
  const box = el("score")
  box.hidden = false
  box.classList.toggle("full", score === 100)
  el("score-value").textContent = `${score}%`

  const missing = el("missing")
  missing.replaceChildren(...set.filter((c) => c.state !== "proved").map(missingItem))
  missing.hidden = missing.childElementCount === 0

  for (const name of Object.keys(cells) as CheckName[]) {
    const check = set.find((c) => c.name === name)
    for (const cell of cells[name]!) mark(cell, check ? MARK[check.state] : null)
  }
  const payout = set.find((c) => c.name === "payout")
  if (payout && cells.payout) setValue(cells.payout[0]!, payoutValue(payout))
  paintAmountSource(verdict, evidence.invoice)

  const lane = el("payout-status")
  lane.hidden = !evidence.bank
  if (evidence.bank && !lane.dataset.lane) payoutLane("pending", "Payout pending")
  renderProvedStep()
}

function missingItem(check: Check): HTMLElement {
  const li = document.createElement("li")
  li.textContent = missingLine(check)
  li.dataset.state = check.state
  if (check.state === "standin") li.id = "standin"
  return li
}

/** Under the figure: where it came from, and whether the proof agrees. */
function paintAmountSource(verdict: MessageVerdict, invoice: Evidence["invoice"]): void {
  const line = el("amount-source")
  const settled = invoice?.bound ? invoice : null
  const from = verdict.amount!.source === "pdf" ? "the PDF" : "the email"
  const [state, text] =
    settled === null
      ? ["read", `Read from ${from}, not proved yet`]
      : settled.amount === "same" && settled.currency === "same"
      ? ["proved", `Proved from ${from}`]
      : settled.amount === "none"
      ? ["absent", "The proof found no total"]
      : ["failed", sentence(settled.note ?? "the proof found another total")]
  line.dataset.state = state
  line.textContent = text
}

function payoutValue(check: Check): string {
  if (check.state === "failed") return sentence(check.note ?? "does not match")
  if (check.state === "pending" && run.payoutError) return "Proof stopped"
  if (!run.payout && !run.payoutStarted && invoiceStopped()) return "Blocked by invoice proof"
  const source = run.source ?? (BRIDGE_KEY_PEM ? "sink" : "stand-in")
  return check.state === "proved" || (check.state === "pending" && source === "sink")
    ? "Bridge delivery"
    : "Stand-in delivery"
}

function evidenceOf(verdict: MessageVerdict): Evidence {
  const payout = run.payout
  return {
    signed: verdict.aligned,
    invoice: run.proof ? invoiceEvidence(run.proof, verdict) : null,
    bank: destinationOf(verdict) !== null && run.route !== "wallet",
    payout: payout
      ? { signedBy: payout.signedBy, join: payout.join }
      : run.payoutError
      ? { stopped: true }
      : null,
  }
}

/** The proof's figures held to the reader's. Everything is null until the proof has settled them. */
function invoiceEvidence(proof: InvoiceProof, verdict: MessageVerdict): Evidence["invoice"] {
  const figures = proof.figures
  const bound = proofClosed(proof)
  if (!figures) return { bound, sender: null, amount: null, currency: null, account: null }

  const read = minorOf(verdict)
  const readCurrency = verdict.amount!.currency.toUpperCase()
  const printed = destinationOf(verdict)
  const { amount, destination } = figures
  return {
    bound,
    sender: namesSender(figures, verdict),
    amount:
      amount.state === "picked"
        ? read !== null && amount.minor === read
          ? "same"
          : "other"
        : amount.state,
    currency:
      amount.state === "picked"
        ? amount.currency === readCurrency
          ? "same"
          : "other"
        : amount.state === "none"
        ? "none"
        : null,
    account: !destination.named
      ? "none"
      : printed !== null && payoutDestinationHash(printed) === destination.hash
      ? "same"
      : "other",
    ...(amount.state === "picked"
      ? { note: `the proof found ${formatMinorUnits(amount.minor, amount.currency)}` }
      : amount.state === "ambiguous"
      ? { note: "the proof cannot pick one total" }
      : {}),
  }
}

function minorOf(verdict: MessageVerdict): bigint | null {
  try {
    return toMinorUnits(verdict.amount!.value, verdict.amount!.currency)
  } catch {
    return null
  }
}

/** Whether the proof published `@` and the From domain, in the signed text or on a page. */
function namesSender(figures: SettledFigures, verdict: MessageVerdict): boolean {
  if (!verdict.payeeDomain) return false
  try {
    const want = payeeDomainHash(verdict.payeeDomain)
    return figures.senderCommits.some((commit) => commit === want)
  } catch {
    return false
  }
}

// ---- the invoice proof --------------------------------------------------------------------------

/** What the leaves settled about the body, before the escrow scores it. */
interface InvoiceProof {
  /** Complete PDF binding and capsule refusals; empty for a complete proof. */
  open: string[]
  /** The leaves' finished digest is the `bh=` the signature covers. */
  coversSignedBody: boolean
  attachment: AttachmentProof | null
  /** The escrow's reading of a closed proof. Null until it closed and the records were opened. */
  figures: SettledFigures | null
}

/** The page proof, where it ran, every seam closed and the roots within the escrow's budget. */
function closedPages(proof: InvoiceProof): PagesProof | null {
  if (proof.open.length) return null
  const attachment = proof.attachment
  if (!attachment || !attachment.pages.proved || attachment.pages.proof.open.length > 0) return null
  if (attachment.pages.proof.roots.length > attachment.pages.proof.budget) return null
  if (attachmentOpen(attachment).length > 0) return null
  return attachment.pages.proof
}

/** Every seam closed and the digest the signature's: what the escrow would take. */
function proofClosed(proof: InvoiceProof): boolean {
  if (proof.open.length || !proof.coversSignedBody) return false
  return proof.attachment === null || closedPages(proof) !== null
}

/** `bh=` is base64 as the sender wrote it; a claim carries the same 32 bytes as two halves. */
function hex(base64: string): string {
  return Array.from(atob(base64), (c) => c.charCodeAt(0).toString(16).padStart(2, "0")).join("")
}

const digestHex = (digest: readonly [string, string]): string =>
  digest.map((half) => BigInt(half).toString(16).padStart(32, "0")).join("")

function summarise(proof: StoredProof, bh: string | null, pdf: boolean): InvoiceProof {
  const open = pdf || proof.attachment || proof.boundBody || proof.format ? pdfProofOpen(proof) : []
  const claim =
    proof.boundBody && open.length === 0
      ? readBoundClaim(proof.boundBody.root.publicInputs).range
      : foldClaims(proof.leaves.map((leaf) => leaf.claim))
  return {
    open,
    coversSignedBody: bh !== null && digestHex(claim.bodyDigest) === hex(bh),
    attachment: proof.attachment ?? null,
    figures: null,
  }
}

/**
 * Open the closed proof's records and score them as the escrow will. A list the escrow would
 * refuse is an open seam, so the proof stays unpayable and the lane says why.
 */
async function settleFigures(id: string, stored: StoredProof, proof: InvoiceProof): Promise<void> {
  const figures = await provedFigures(stored, async () =>
    decodeBody((await request({ type: "SIGNED_BODY", id })).base64),
  )
  const { amount } = figures
  if (amount.state === "refused") proof.open.push(`Candidates: ${amount.refusal}`)
  else proof.figures = { ...figures, amount }
}

const RELOAD_PROVER =
  "Reload the extension in chrome://extensions, then reopen this pay page to use the updated PDF prover."
let proverReloadRequired = false
/** A deterministic preflight refusal cannot be repaired by changing proving transport. */
let proofUnavailable: string | null = null
/** The job finished but its result was pruned, so nothing arrives without a fresh run. */
let proofDropped = false

/** A newly opened tab can load this bundle while Chrome still holds the previous background worker. */
async function requestCurrentProof(id: string, again = false): Promise<void> {
  const job = await request({ type: "PROVE_START", id, again })
  if (job?.pdfRevision !== PDF_PROOF_REVISION) {
    proverReloadRequired = true
    throw new Error(RELOAD_PROVER)
  }
}

/**
 * The invoice proof, wherever it is. Reading the invoice queues it, so the page usually opens onto
 * a run under way, and a page opened later reattaches to a run it never started.
 */
function watchProof(id: string, verdict: MessageVerdict): void {
  const again = el("prove-again") as HTMLButtonElement
  let refreshing = false
  let renderVersion = 0

  const refreshProof = async (): Promise<void> => {
    invoiceLane("running", "Refreshing the saved PDF proof")
    if (refreshing) return
    refreshing = true
    try {
      await requestCurrentProof(id)
    } catch (error) {
      again.disabled = proverReloadRequired
      invoiceLane("stopped", `Could not refresh the PDF proof: ${why(error)}`)
    } finally {
      refreshing = false
    }
  }

  const renderJob = async (job: ProofJob | null): Promise<void> => {
    const version = ++renderVersion
    run.job = job
    run.proof = null
    paintProverWhere()
    // Offered once a proof was asked for, and not while one runs.
    again.hidden = job === null
    again.disabled =
      proverReloadRequired || (job !== null && job.status !== "done" && job.status !== "failed")
    if (proverReloadRequired) return invoiceLane("stopped", RELOAD_PROVER)
    if (job === null) return invoiceLane("pending", await ready())
    const pdf = verdict.amount?.source === "pdf" || verdict.payoutSource === "pdf"
    if (job.status === "failed" && pdf && job.pdfRevision !== PDF_PROOF_REVISION) {
      await refreshProof()
      return
    }
    if (job.status === "failed") {
      invoiceLane("stopped", `Invoice proof stopped: ${job.error ?? "no reason given"}`)
      if (run.pressed) retry()
      return
    }
    if (job.status !== "done") {
      const behind = job.status === "queued" && (await behindAnother(id))
      return invoiceLane("running", `Invoice ${lower(proofLine(job, Date.now(), behind))}`)
    }

    const stored = await readResult(id)
    if (version !== renderVersion) return
    proofDropped = stored === null
    if (stored === null) return invoiceLane("pending", "Invoice proof dropped, prove again")
    if (pdf && needsProofRefresh(job, stored)) {
      await refreshProof()
      return
    }
    let proof: InvoiceProof
    try {
      proof = summarise(stored, verdict.bodyHash, pdf)
    } catch (error) {
      return invoiceLane("stopped", `Invoice proof stopped: ${why(error)}`)
    }
    if (proofClosed(proof)) {
      invoiceLane("running", "Reading the proof")
      try {
        await settleFigures(id, stored, proof)
      } catch (error) {
        proof.open.push(why(error))
      }
      if (version !== renderVersion) return
    }
    run.proof = proof
    paintInvoiceLane(proof, job, pdf)
    timings()
  }

  watchJob(id, (job) => void renderJob(job).finally(() => render(verdict)))
}

/** The lane's one line for a finished job, from what the proof settled. */
function paintInvoiceLane(proof: InvoiceProof, job: ProofJob, pdf: boolean): void {
  if (proof.open.length) {
    return invoiceLane(
      "stopped",
      pdf
        ? `PDF proof incomplete. ${proof.open.join("; ")}`
        : `Invoice proof stopped: ${proof.open.join("; ")}`,
    )
  }
  if (!proof.coversSignedBody)
    return invoiceLane("stopped", "Invoice proof stopped: not the signed body")
  if (pdf && !proof.attachment)
    return invoiceLane("stopped", "Invoice proof stopped: the PDF proof is missing")
  if (proof.attachment && attachmentOpen(proof.attachment).length > 0) {
    return invoiceLane(
      "stopped",
      `PDF proof incomplete. ${attachmentOpen(proof.attachment).join("; ")}`,
    )
  }
  const amount = proof.figures?.amount
  if (amount?.state === "none")
    return invoiceLane("stopped", "Invoice proved, but it names no total")
  if (amount?.state === "ambiguous") {
    return invoiceLane("stopped", "Invoice proved, but the total is ambiguous")
  }
  invoiceLane("proved", `Invoice proved in ${took(job)}`)
}

const lower = (text: string): string => text.charAt(0).toLowerCase() + text.slice(1)
const sentence = (text: string): string => text.charAt(0).toUpperCase() + text.slice(1)

/** The proof is queued, or queued again, when there is none to wait for. */
async function ensureProof(id: string): Promise<void> {
  if (run.job === null || run.job.status === "failed") await request({ type: "PROVE_START", id })
}

async function ready(): Promise<string> {
  const env = await readEnv()
  return env?.blocked ? `Invoice proof blocked here: ${env.blocked}` : "Invoice not proved yet"
}

/** The popup's setting, as last read. Null means browser proving. */
let proverConfig: ProverConfig | null = null

/** Where the next proof runs. The switch is the popup's, so this page only names it. */
function wireProverWhere(): void {
  const read = (): void =>
    void readProverConfig().then((config) => {
      proverConfig = config
      paintProverWhere()
    })
  read()
  chrome.storage.onChanged.addListener((changes, area) => {
    if (area === "local" && CONFIG_KEY in changes) read()
  })
}

function paintProverWhere(): void {
  const line = el("prove-where")
  const config = proverConfig
  line.textContent =
    config?.where === "remote" && config.baseUrl
      ? `Proofs go to ${new URL(config.baseUrl).host}`
      : config?.where === "local" || run.job?.where !== "remote"
      ? "Proofs are made in this browser"
      : "Proofs go to the proving service"
  line.hidden = false
}

/**
 * Retry through the prover the extension is set to: the proving service, or this browser. After a
 * refusal nothing was watching the job, so the watch starts once the run is asked for.
 */
function wireProveAgain(id: string, verdict: MessageVerdict): void {
  const button = el("prove-again") as HTMLButtonElement
  button.onclick = () => {
    button.disabled = true
    run.proof = null
    const unwatched = proofUnavailable !== null
    proofUnavailable = null
    void readProverConfig()
      .then((config) => {
        invoiceLane(
          "running",
          config?.where === "remote"
            ? "Invoice proving again on the proving service"
            : "Invoice proving again in this browser",
        )
        return requestCurrentProof(id, true)
      })
      .then(() => {
        if (unwatched) watchProof(id, verdict)
      })
      .catch((error: unknown) => {
        invoiceLane("stopped", `Invoice proof stopped: ${why(error)}`)
        button.disabled = proverReloadRequired
      })
      .finally(renderProvedStep)
  }
}

// ---- what is payable ----------------------------------------------------------------------------

/** The figures a payment is made for: the proof's, with the printed account they hash to. */
interface Payable extends ProvedInvoice {
  payeeDomain: string
}

/**
 * The proof's figures where the reader agrees with every one of them, else null. The disagreement
 * itself is on the rows: this only decides whether there is anything to pay.
 */
function payableOf(verdict: MessageVerdict): Payable | null {
  const figures = run.proof?.figures
  const printed = destinationOf(verdict)
  if (!figures || !run.proof || !proofClosed(run.proof) || !printed || !verdict.payeeDomain)
    return null
  const invoice = invoiceEvidence(run.proof, verdict)
  const agrees = (state: Settled | "ambiguous") => state === "same"
  if (
    !invoice?.sender ||
    !agrees(invoice.amount) ||
    !agrees(invoice.currency) ||
    !agrees(invoice.account) ||
    figures.amount.state !== "picked" ||
    !figures.destination.named
  )
    return null
  return {
    destination: printed,
    ibanHash: figures.destination.hash,
    minor: figures.amount.minor,
    value: figures.amount.value,
    currency: figures.amount.currency,
    payeeDomain: verdict.payeeDomain,
  }
}

/** The first invoice check that keeps the payment from being offered, in the score's words. */
function unpayable(verdict: MessageVerdict): string {
  const failed = checks(evidenceOf(verdict)).find(
    (check) => check.name !== "payout" && check.name !== "signature" && check.state !== "proved",
  )
  return failed ? lower(missingLine(failed)) : "the proof and the reading do not agree"
}

/** Why the press is not on offer: the proof stopped, or it disagrees with what was read. */
function paymentBlocked(): boolean {
  if (invoiceStopped()) return true
  const proof = run.proof
  return proof !== null && proof.figures !== null && shown !== null && payableOf(shown) === null
}

/**
 * Waits for the proof to close and settle its figures. The invoice lane is the signal: it stops
 * for every refusal, and a finished job with nothing to read is not going to change on its own.
 */
async function closedPayable(verdict: MessageVerdict): Promise<Payable> {
  step("created", "active", "Waiting on the invoice proof")
  for (;;) {
    const lane = el("prove-status")
    if (lane.dataset.lane === "stopped")
      throw new Error(lower(lane.textContent ?? "invoice proof stopped"))
    if (run.proof?.figures) {
      const payable = payableOf(verdict)
      if (!payable) throw new Error(`not payable: ${unpayable(verdict)}`)
      return payable
    }
    if (proofDropped) throw new Error("the invoice proof was dropped; prove it again")
    await new Promise((resolve) => setTimeout(resolve, 2_000))
  }
}

// ---- the press ----------------------------------------------------------------------------------

/**
 * One press: read the message, wait for the invoice proof, create the payment for the proved
 * figures, prove the payout over it, hand the wallet the result. A service that is not there is
 * not a refusal: the payout is then proved over a delivery the page signs itself.
 */
function wirePay(id: string, verdict: MessageVerdict): void {
  const button = el("pay-service") as HTMLButtonElement
  if (!verdict.amount) return

  button.hidden = false
  wireProverWhere()
  wireProveAgain(id, verdict)
  renderProvedStep()

  button.onclick = () => {
    if (paymentBlocked() || run.paying) return
    run.pressed = true
    run.paying = true
    button.disabled = true
    button.textContent = "Paying…"
    void (async () => {
      if (!run.raw) {
        step("created", "active", "Reading the message")
        run.raw = (await request({ type: "RAW_MESSAGE", id })).base64
      }
      try {
        await ensureProof(id)
      } catch (error) {
        invoiceLane("stopped", `Invoice proof stopped: ${why(error)}`)
        renderProvedStep()
        throw error
      }
      let payable: Payable
      try {
        payable = await closedPayable(verdict)
      } catch (error) {
        step("created", "failed", `Stopped: ${why(error)}`)
        throw error
      }
      if (!run.route) await payThroughService(id, verdict, payable)
      if (run.payout) await handOffToWallet(id, run.payout, verdict, payable)
      else await payoutHalf(id, verdict, payable)
    })()
      .catch(retry)
      .finally(() => {
        run.paying = false
        renderProvedStep()
      })
  }
}

/** The press can be taken again. */
function retry(): void {
  const button = el("pay-service") as HTMLButtonElement
  button.hidden = false
  button.disabled = paymentBlocked() || run.paying
  button.textContent = "Try again"
}

/** Nothing left for the press to do. */
function settle(): void {
  ;(el("pay-service") as HTMLButtonElement).hidden = true
}

/** File the message, quote it, and pay at the quoted ceiling. Every failure is stepped here. */
async function payThroughService(
  id: string,
  verdict: MessageVerdict,
  payable: Payable,
): Promise<void> {
  const invoiced = { value: payable.value, currency: payable.currency }
  el("pay-service-link").hidden = true
  const say = (line: string) => step("created", "active", line)

  // Which chain this payment is made on. The escrow's terms are minted against it, so it is shown
  // before anything is signed rather than discovered when a claim will not verify.
  const network = await readNetwork()
  detailRow("Network", describeNetwork(network))

  try {
    const raw = run.raw!
    say("Filing")
    await fileInvoice({
      messageId: id,
      raw,
      extraction: {
        amount: invoiced,
        ...(verdict.reference ? { reference: verdict.reference } : {}),
        ...("iban" in payable.destination
          ? { iban: payable.destination.iban }
          : { ukAccount: payable.destination.ukAccount }),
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
    const quote = await quotePayment({ messageId: id, invoiced })

    say(`Creating the payment, up to ${quote.debit.maxDisplay}`)
    const invoiceProof = quote.route === "wallet" ? await escrowProof(id, raw) : undefined
    const created = await payInvoice({
      messageId: id,
      invoiced,
      approvedMaxInput: quote.debit.max,
      ...(invoiceProof ? { invoiceProof } : {}),
    })
    if (!sameFigure(created.invoiced, payable)) {
      throw new Error(
        `the service created a payment for ${created.invoiced.value} ${created.invoiced.currency}`,
      )
    }

    run.created = created
    run.route = created.route === "bank" ? "bank" : "wallet"
    if (created.deposit) step("created", "done", "Transfer created, nothing sent yet")
    else {
      step("created", "done", "Escrow opened")
      // The service's own deposit funds the escrow in one tx, and answers once it has landed.
      const block = created.escrowTx?.block
      if (created.txHash)
        step("funded", "done", block ? `Escrow funded in block ${block}` : "Escrow funded")
      else step("funded", "active", "Deposit not reported")
    }
    showPayment(created)
  } catch (error) {
    if (error instanceof ServiceRefused) {
      // The funding leg refused: the transfer waits at Bridge and nothing moved.
      const refused = fundingRefusal(error)
      if (refused) {
        detailRow("Transfer", refused.transferId)
        detailRow("Deposit address", refused.toAddress)
        if (refused.amount) detailRow("Fund by hand", refused.amount)
        step("created", "done", "Transfer created, nothing sent yet")
        step("funded", "failed", "Not funded, the transfer waits at Bridge")
      } else {
        step("created", "failed", `Refused: ${error.refusal}`)
        step("funded", "failed", "Not funded")
      }
      throw error
    }
    if (!(error instanceof ServiceUnreachable)) {
      step("created", "failed", `Stopped: ${why(error)}`)
      throw error
    }
    step("created", "skipped", `No invoice service at ${new URL(error.origin).host}`)
    step("funded", "skipped", "No payment created")
    run.route = "none"
  }
  if (run.route === "wallet") {
    walletRoute()
    settle()
  }
}

/** The service echoes the figure it created the payment for; it has to be the proof's. */
function sameFigure(echoed: { value: string; currency: string }, payable: Payable): boolean {
  try {
    return (
      echoed.currency.toUpperCase() === payable.currency &&
      toMinorUnits(echoed.value, echoed.currency) === payable.minor
    )
  } catch {
    return false
  }
}

/**
 * The invoice proof, for an escrow that opens only against it: the leaves as the prover published
 * them and the message they were made over. Waits for a proof still running.
 */
async function escrowProof(id: string, raw: string): Promise<InvoiceProofBody> {
  step("funded", "active", "Waiting on the invoice proof")
  for (;;) {
    const stored = await readResult(id)
    if (stored) {
      step("funded", "active", "Proving the deposit")
      return legacyInvoiceProof(raw, stored)
    }
    if (run.job?.status === "failed")
      throw new Error(`invoice proof stopped: ${run.job.error ?? "no reason given"}`)
    await new Promise((resolve) => setTimeout(resolve, 2_000))
  }
}

/** What an operator acts on, and the provider's check of the holder. */
function showPayment(created: PayOutcome): void {
  detailRow("Intent", created.intentId)
  const deposit = created.deposit
  if (deposit) {
    detailRow("Transfer", deposit.transferId)
    detailRow("Deposit address", deposit.toAddress)
    detailRow("Fund", `${deposit.amount} ${deposit.currency.toUpperCase()} on ${deposit.chain}`)
    const level = deposit.payout.matchLevel
    if (level !== "unverified") {
      const matched = level === "match" || level === "close_match"
      row(el("rows"), "Holder", sentence(level.replace(/_/g, " ")), matched ? "verified" : "failed")
    }
  } else detailRow("Debit", `${created.debit.quotedDisplay}, up to ${created.debit.maxDisplay}`)
  if (created.txHash) detailRow("Escrow tx", created.txHash)
  if (created.accountChanged) {
    row(el("rows"), "Previous account", created.accountChanged.from.join(", ")).classList.add(
      "warn",
    )
  }
  if (created.funding) watchFunding(created)

  // The link a supplier opens. On the bank route there is none, by design.
  if (created.claim) {
    const walletUrl = created.claim.walletUrl
    void readWalletOrigin().then((origin) => showHandoffLink(onWallet(walletUrl, origin)))
  }
}

/** A wallet payment pays no account, so the account's rows and the payout's go. */
function walletRoute(): void {
  const [first, ...rest] = cells.account ?? []
  if (first) {
    first.previousElementSibling!.textContent = "Pays to"
    setValue(first, "Wallet, on claim")
    mark(first, null)
  }
  for (const cell of [...rest, ...(cells.payout ?? [])]) {
    cell.hidden = true
    ;(cell.previousElementSibling as HTMLElement).hidden = true
  }
  delete cells.account
  delete cells.payout
}

/**
 * The funding leg: the L2 burn towards the deposit address and the L1 release it waits on. A poll
 * that fails is retried on the next tick: the burn has happened either way.
 */
function watchFunding(created: PayOutcome): void {
  const funding = created.funding!
  const symbol = funding.token?.symbol ?? created.deposit?.currency.toUpperCase() ?? ""
  detailRow("Funding tx", funding.l2TxHash)

  const landed = (state: string, leg: FundingLeg): boolean => {
    if (state !== "funded" || !leg.l1) return false
    step("funded", "done", `${leg.amount} ${symbol} landed`)
    if (leg.l1.txHash) detailRow("L1 tx", leg.l1.txHash)
    return true
  }
  if (landed(created.state, funding)) return
  step("funded", "active", "Waiting on L1")

  const poll = async (): Promise<void> => {
    try {
      const status = await intentStatus(created.intentId)
      if (landed(status.state, status.funding)) return
      step("funded", "active", "Waiting on L1")
    } catch {
      step("funded", "active", "Waiting on L1, retrying")
    }
    setTimeout(() => void poll(), FUNDING_POLL_MS)
  }
  setTimeout(() => void poll(), FUNDING_POLL_MS)
}

const FUNDING_POLL_MS = 4_000

// ---- the payout proof ---------------------------------------------------------------------------

/**
 * The payout half, once the service has answered: Bridge's delivery for the proved figures, proved
 * here and joined to them, then handed to the wallet. Throws where it stopped, with the lane and
 * the rows already saying why.
 */
async function payoutHalf(id: string, verdict: MessageVerdict, payable: Payable): Promise<void> {
  render(verdict)
  if (run.route === null || run.route === "wallet" || run.payoutStarted) return
  run.payoutStarted = true
  run.payoutError = null
  settle()

  const source = deliverySource()
  run.source = source.kind
  const started = Date.now()
  let stage: PayoutStage | null = null
  // Proving runs in bb.js's workers, so the clock keeps moving; solving does not.
  const say = () =>
    payoutLane(
      "running",
      `Payout ${stage ? STAGES[stage] : "starting"}, ${elapsed(Date.now() - started)}`,
    )
  say()
  render(verdict)
  const ticking = setInterval(say, 1000)

  let result: PayoutOutcome
  try {
    result = await runPayout(
      {
        invoice: payable,
        source,
        ...(PINNED_THREADS !== undefined ? { threads: PINNED_THREADS } : {}),
      },
      async (next) => {
        stage = next
        say()
        await paint()
      },
    )
  } catch (error) {
    clearInterval(ticking)
    run.payoutStarted = false
    run.payoutError = why(error)
    payoutLane("stopped", `Payout proof stopped: ${why(error)}`)
    render(verdict)
    throw error
  }
  clearInterval(ticking)
  run.payout = result
  payoutLane("proved", `Payout proved in ${elapsed(result.totalMs)}`)
  timings()
  render(verdict)
  try {
    await handOffToWallet(id, result, verdict, payable)
  } finally {
    render(verdict)
  }
}

/**
 * Prepare the whole witness locally and keep it in the extension for the payer's wallet. The link
 * shows the proved figures and nothing the reader alone supplied.
 */
async function handOffToWallet(
  id: string,
  payout: PayoutOutcome,
  verdict: MessageVerdict,
  payable: Payable,
): Promise<void> {
  const created = run.created
  const deposit = created?.deposit
  if (!created || !deposit || !run.raw) return
  try {
    if (!payout.join.agrees)
      throw new Error(`The invoice and transfer disagree on the ${payout.join.on}`)
    if (payout.signedBy !== "Bridge")
      throw new Error("A bank payment needs Bridge's signed transfer")
    if (!payout.transfer) throw new Error("The payout proof has no verified transfer details")
    step("funded", "active", "Preparing the payment for your wallet")
    const prepared = await prepareHandoffTransfer({
      intentId: created.intentId,
      transferId: deposit.transferId,
      transfer: payout.transfer,
    })
    const stored = await readResult(id)
    if (!stored) throw new Error("The invoice proof is missing; prove the invoice again")
    const invoice = await browserInvoiceWitness({
      raw: run.raw,
      proof: stored,
      payeeDomain: payable.payeeDomain,
      readAttachmentKeys: async () => {
        const [{ createBbPort }, { bundledArtifacts }, { readAttachmentKeys }] = await Promise.all([
          import("../prove/tree/bbPort"),
          import("../prove/artifacts"),
          import("../prove/pipeline"),
        ])
        const port = await createBbPort({
          artifacts: bundledArtifacts(),
          ...(PINNED_THREADS !== undefined ? { threads: PINNED_THREADS } : {}),
        })
        try {
          return await readAttachmentKeys(port)
        } finally {
          await port.dispose()
        }
      },
    })
    if (prepared.expiresAt <= Date.now()) throw new TransferExpired()
    const network = await readNetwork()
    const link = await keepLocalHandoff({
      link: {
        v: 2,
        network,
        invoice: { intentId: created.intentId, dkimKeyHash: invoice.dkimKeyHash },
        transferId: deposit.transferId,
        expiresAt: prepared.expiresAt,
        show: {
          payeeDomain: payable.payeeDomain,
          destination: payable.destination,
          invoiced: { value: payable.value, currency: payable.currency },
          deposit: {
            toAddress: prepared.deposit.toAddress,
            amount: prepared.deposit.amount,
            currency: prepared.deposit.currency,
            chain: prepared.deposit.chain,
          },
        },
      },
      invoice,
      payout: payout.proof,
    })
    run.handed = link
    const url = clientHandoffUrl(link, await readWalletOrigin())
    run.linkUrl = url
    showHandoffLink(url)
    detailRow("Pays on", describeNetwork(network))
    step("funded", "active", "Open the link in your wallet to send it")
    settle()
    void watchHandoff(created.intentId, deposit.transferId)
  } catch (error) {
    if (error instanceof TransferExpired) {
      run.created = null
      run.route = null
      run.payoutStarted = false
      run.payout = null
      run.handed = null
      run.linkUrl = null
      el("pay-service-link").hidden = true
    }
    step("funded", "failed", `Not sent: ${why(error)}`)
    throw error
  }
}

/**
 * Watch the transfer the claim funded, for the one state a person has to do something about.
 *
 * `underfunded` means Bridge took the deposit and still needs more before it pays the supplier:
 * the rate moved further than the padding Bridge built into the source amount. Paying the rest is a
 * second transfer under the same customer, which this page cannot mint, so it says what is owed and
 * stops rather than looking like it is still working.
 */
async function watchTransfer(intentId: string, transferId: string): Promise<void> {
  const deadline = Date.now() + 10 * 60_000
  while (Date.now() < deadline) {
    await new Promise((resolve) => setTimeout(resolve, 15_000))
    let status
    try {
      status = await transferStatus(intentId, transferId)
    } catch {
      return
    }
    if (status.shortfall) {
      const { amount, currency, chain } = status.shortfall
      detailRow("Short by", `${amount} ${currency.toUpperCase()} on ${chain}`)
      step(
        "funded",
        "failed",
        `Bridge is short ${amount} ${currency.toUpperCase()}, so it has not paid yet`,
      )
      return
    }
    if (!status.awaitingFunds) return
  }
}

/** Open the payer's wallet on its own origin, where the passkey is available. */
function showHandoffLink(url: string): void {
  ;(el("pay-service-open") as HTMLAnchorElement).href = url
  el("pay-service-link").hidden = false
}

/**
 * Wait for the wallet to report its transaction to the extension, then watch Bridge for delivery.
 */
async function watchHandoff(intentId: string, transferId: string): Promise<void> {
  const handed = run.handed
  if (!handed) return
  const deadline = Date.now() + 30 * 60_000
  while (Date.now() < deadline) {
    await new Promise((resolve) => setTimeout(resolve, HANDOFF_POLL_MS))
    let sent
    try {
      ;({ sent } = await localHandoffStatus(handed.proofs.id, handed.proofs.token))
    } catch {
      continue
    }
    if (!sent) continue
    detailRow("Escrow", sent.escrowAddress)
    detailRow("Escrow tx", sent.txHash)
    step("funded", "done", `Sent by your wallet, tx ${sent.txHash}`)
    // Sent is not paid. Bridge decides that, and the one answer a payer has to act on is a
    // deposit that landed short.
    void watchTransfer(intentId, transferId)
    return
  }
}

const HANDOFF_POLL_MS = 3_000

/**
 * Which chain this payment is minted against, set before the press.
 *
 * The escrow's terms are minted against one network and its claim reads the chain id and rollup
 * version out of its own context, so this decides where the link is payable. Only the sandbox has
 * a node address worth assuming; anything else names its own.
 */
function wireNetwork(): void {
  const name = el("network-name") as HTMLSelectElement
  const node = el("network-node") as HTMLInputElement
  const note = el("network-note")

  const nodeField = node.closest("label") as HTMLElement
  // The node field shows where a network needs naming; the sandbox's is assumed and only described.
  const paint = (choice: { name: NetworkName; nodeUrl: string }) => {
    const assumed = choice.name === "sandbox" && choice.nodeUrl === SANDBOX_NODE_URL
    nodeField.hidden = assumed
    try {
      note.textContent = assumed ? "" : describeNetwork(choice)
    } catch {
      note.textContent = "Name the node this network answers on"
    }
  }

  void readNetwork().then((choice) => {
    name.value = choice.name
    node.value = choice.nodeUrl
    paint(choice)
  })

  const save = (): void => {
    const choice = { name: name.value as NetworkName, nodeUrl: node.value.trim() }
    writeNetwork(choice).then(
      () => paint(choice),
      (error: unknown) => (note.textContent = why(error)),
    )
  }

  name.onchange = () => {
    if (name.value === "sandbox") node.value = SANDBOX_NODE_URL
    nodeField.hidden = name.value === "sandbox"
    // A network with no node of its own is not saved until one is named, so a half-set choice
    // never reaches a link.
    if (node.value.trim()) save()
    else note.textContent = `Name the node ${name.value} answers on`
  }
  node.onchange = save
}

/**
 * The account the invoice's currency can reach: a GBP invoice pays its UK pair, since SEPA carries
 * no pounds, and anything else pays the IBAN. Mirrors mail-core's `preferredDestination`.
 */
function destinationOf(verdict: MessageVerdict): PayoutDestination | null {
  const iban = verdict.iban ? { iban: verdict.iban } : null
  const pair = verdict.ukAccount ? { ukAccount: verdict.ukAccount } : null
  return verdict.amount?.currency === "GBP" ? pair ?? iban : iban ?? pair
}

/**
 * Bridge's key, registered and never taken from the service: the service serves the deliveries, so
 * it must not also say whose signature they carry.
 */
const BRIDGE_KEY_PEM = import.meta.env.VITE_BRIDGE_WEBHOOK_PUBLIC_KEY as string | undefined

function deliverySource(): DeliverySource {
  const deposit = run.created?.deposit
  if (run.created && deposit && BRIDGE_KEY_PEM) {
    const service = deliveriesSource(run.created.intentId)
    return {
      kind: "sink",
      sinkUrl: service.sinkUrl,
      fetch: service.fetch,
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
  signing: "signing a stand-in delivery",
  polling: "waiting for Bridge",
  reading: "reading the delivery",
  loading: "loading",
  executing: "solving",
  proving: "proving",
  verifying: "verifying",
}

/** One frame, so a status written before a blocking stage is on screen when it starts. */
const paint = (): Promise<void> =>
  new Promise((resolve) => requestAnimationFrame(() => setTimeout(resolve, 0)))

function elapsed(ms: number): string {
  const seconds = Math.max(0, Math.round(ms / 1000))
  if (seconds < 60) return `${seconds}s`
  const rest = seconds % 60
  return rest === 0 ? `${seconds / 60}m` : `${Math.floor(seconds / 60)}m ${rest}s`
}

const took = (job: ProofJob): string =>
  job.finishedAt !== null && job.startedAt !== null
    ? elapsed(job.finishedAt - job.startedAt)
    : "under a minute"

function timings(): void {
  const parts: string[] = []
  const job = run.job
  if (run.proof && job?.status === "done") {
    parts.push(`invoice ${took(job)}${job.where === "remote" ? " on the server" : ""}`)
  }
  if (run.payout) parts.push(`payout ${elapsed(run.payout.totalMs)}`)
  if (parts.length > 0) detailRow("Timings", sentence(parts.join(", ")))
}

// ---- the stepper --------------------------------------------------------------------------------

type Step = "scanned" | "extracted" | "created" | "proved" | "funded"
type StepState = "pending" | "active" | "done" | "failed" | "skipped"
type LaneState = "proved" | "running" | "pending" | "stopped"

function step(name: Step, state: StepState, line?: string): void {
  const li = el(`step-${name}`)
  li.dataset.state = state
  if (line !== undefined) li.querySelector(".step-line")!.textContent = line
}

function lane(id: string, state: LaneState, text: string): void {
  const span = el(id)
  span.dataset.lane = state
  span.textContent = text
}
const invoiceLane = (state: LaneState, text: string) => {
  lane("prove-status", state, text)
  renderProvedStep()
}
const payoutLane = (state: LaneState, text: string) => lane("payout-status", state, text)
const invoiceStopped = () => el("prove-status").dataset.lane === "stopped"

/** Done once every proof on offer has landed; failed the moment one stops. */
function renderProvedStep(): void {
  const stopped = invoiceStopped()
  const payout = el("payout-status")
  if (!payout.hidden && !run.payout && !run.payoutStarted && !run.payoutError) {
    if (stopped) {
      payout.dataset.invoiceBlocked = "true"
      payoutLane("stopped", "Payout blocked: invoice proof unavailable")
    } else if (payout.dataset.invoiceBlocked) {
      delete payout.dataset.invoiceBlocked
      payoutLane("pending", "Payout pending")
    }
  }
  ;(el("pay-service") as HTMLButtonElement).disabled = paymentBlocked() || run.paying
  const lanes = [el("prove-status"), el("payout-status")]
    .filter((span) => !span.hidden)
    .map((span) => span.dataset.lane ?? "pending")
  step(
    "proved",
    lanes.includes("stopped")
      ? "failed"
      : lanes.every((state) => state === "proved")
      ? "done"
      : lanes.some((state) => state === "running" || state === "proved")
      ? "active"
      : "pending",
  )
}

function fail(at: Step, title: string, line: string): void {
  document.body.dataset.state = "failed"
  step(at, "failed", line)
  el("title").textContent = title
  el("amount").textContent = ""
  el("amount-source").textContent = ""
  el("score").hidden = true
  el("missing").hidden = true
}

// ---- rows ---------------------------------------------------------------------------------------

type Mark = "proved" | "verified" | "read" | "pending" | "stand-in" | "failed" | "absent"

function row(list: HTMLElement, label: string, value: string, kind?: Mark): HTMLElement {
  const dt = document.createElement("dt")
  dt.textContent = label
  const dd = document.createElement("dd")
  setValue(dd, value)
  if (kind) mark(dd, kind)
  list.append(dt, dd)
  return dd
}

const detailCells = new Map<string, HTMLElement>()

/** A row under Details, replaced in place when it is written again. */
function detailRow(label: string, value: string): void {
  const found = detailCells.get(label)
  if (found) return setValue(found, value)
  detailCells.set(label, row(el("details-rows"), label, value))
  el("details").hidden = false
}

const LONG_ID = /^(0x[0-9a-f]{16,}|[0-9a-f]{8}-[0-9a-f-]{27})$/i

/** A long id is cut in the middle; the whole of it is on hover and a click copies it. */
function setValue(dd: HTMLElement, value: string): void {
  let node: HTMLElement
  if (LONG_ID.test(value)) {
    const copy = document.createElement("button")
    copy.type = "button"
    copy.className = "value copy"
    copy.title = value
    copy.textContent = `${value.slice(0, value.startsWith("0x") ? 6 : 8)}…${value.slice(-4)}`
    copy.onclick = () =>
      void navigator.clipboard.writeText(value).then(() => {
        copy.dataset.copied = ""
        setTimeout(() => delete copy.dataset.copied, 1200)
      })
    node = copy
  } else {
    node = document.createElement("span")
    node.className = "value"
    node.textContent = value
  }
  const old = dd.querySelector(".value")
  if (old) old.replaceWith(node)
  else dd.prepend(node)
}

/** The mark carries its word in an attribute, so the cell's text stays exactly the value. */
function mark(cell: HTMLElement, kind: Mark | null): void {
  let span = cell.querySelector<HTMLElement>(".mark")
  if (kind === null) return span?.remove()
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
