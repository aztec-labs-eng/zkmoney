/**
 * The payment page, opened from the card's Pay button.
 *
 * It re-verifies rather than taking anything from the card: only the message id crosses, and an id
 * is not content.
 *
 * One press files, quotes and pays through the service and makes sure the invoice proof is queued.
 * Once both have landed it proves the payout over the deposit the service created. A wallet payment
 * has no deposit, so the payout is skipped and the claim link shown.
 *
 * The stepper is the status. The score and the table's marks come from one set of checks
 * (`confidence.ts`), so they cannot disagree.
 *
 * The invoice proof runs in the offscreen document, which outlives this tab; the page reads it back
 * out of `chrome.storage`. The payout proof runs here: one circuit, about a minute.
 */

import { foldClaims } from "../prove/tree/claim"
import { readBoundClaim } from "../prove/tree/bound"
import { ZERO_FIELD } from "../prove/tree/field"
import { payeeDomainHash } from "../prove/tree/sender"
import { attachmentOpen, type AttachmentProof, type PagesProof } from "../prove/attachment"
import { finalizeDestination, type Destination } from "../pay/destination"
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
import { browserInvoiceWitness } from "../pay/invoiceWitness"
import { clientHandoffUrl, type ClientHandoffLink } from "../pay/handoffLink"
import { toMinorUnits } from "../pay/money"
import { describeNetwork, readNetwork, writeNetwork, SANDBOX_NODE_URL, type NetworkName } from "../pay/network"
import { payoutDestinationHash, type PayoutDestination } from "../pay/bridgeWebhook"
import { runPayout, type DeliverySource, type PayoutOutcome, type PayoutStage } from "./payout"
import { needsProofRefresh, PDF_PROOF_REVISION, readEnv, readResult, type ProofJob, type StoredProof } from "../prove/queue/store"
import { CONFIG_KEY, readProverConfig, writeProverConfig, type ProverConfig } from "../prove/index"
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
    showInvoice(verdict)
    step("extracted", "done", extractedLine(verdict))
    render(verdict)
  } catch (error) {
    return fail("extracted", "Could not read this invoice", why(error))
  }

  // Its own try: a proving surface that fails to wire is not a message that failed to read.
  try {
    if (verdict.provability?.level === "none") {
      proofUnavailable = verdict.provability.reasons.join("; ") || "this invoice is outside the supported proof profile"
      invoiceLane("stopped", `Invoice proof unavailable: ${proofUnavailable}`)
      render(verdict)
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

/** What the leaves, and the page proof over a PDF, settled about the invoice as read. */
function invoiceEvidence(proof: InvoiceProof, verdict: MessageVerdict): Evidence["invoice"] {
  const pages = closedPages(proof)
  const pdf = verdict.amount?.source === "pdf" || verdict.payoutSource === "pdf"
  // Everything the sender could be printed in was read by a proof.
  const covered = pages !== null || (!proof.attachment && !pdf)
  const minor = provenMinor(proof)
  return {
    bound: proof.coversSignedBody && proof.open.length === 0,
    sender: namesSender(proof, verdict) ? true : covered ? false : null,
    amount: minor === null ? null : minor === minorOf(verdict),
    account: accountEvidence(proof, pages, destinationOf(verdict)),
  }
}

function minorOf(verdict: MessageVerdict): bigint | null {
  try {
    return toMinorUnits(verdict.amount!.value, verdict.amount!.currency)
  } catch {
    return null
  }
}

/** Whether an account a proof named is the one printed, reduced the way the escrow reduces it. */
function accountEvidence(
  proof: InvoiceProof,
  pages: PagesProof | null,
  printed: PayoutDestination | null,
): "same" | "other" | null {
  if (!printed) return null
  const named = [proof.destination, pages ? finalizeDestination(pages.dest) : null].filter(
    (d): d is Extract<Destination, { named: true }> => d?.named === true,
  )
  if (named.length === 0) return null
  const want = payoutDestinationHash(printed)
  return named.some((d) => d.hash === want) ? "same" : "other"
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

// ---- the invoice proof --------------------------------------------------------------------------

/** What the leaves settled about the body, before the escrow scores it. */
interface InvoiceProof {
  /** Complete PDF binding and capsule refusals; empty for a complete proof. */
  open: string[]
  /** The leaves' finished digest is the `bh=` the signature covers. */
  coversSignedBody: boolean
  /** What the leaves read as the payout account, reduced the way the escrow reduces it. */
  destination: Destination
  /** `invoice_dkim::payee_field` over a domain the leaves found printed after an '@', or zero. */
  senderCommit: string
  candidates: number
  /** The largest figure the sweep found, in minor units. */
  minorUnits: string
  attachment: AttachmentProof | null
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

/** `bh=` is base64 as the sender wrote it; a claim carries the same 32 bytes as two halves. */
function hex(base64: string): string {
  return Array.from(atob(base64), (c) => c.charCodeAt(0).toString(16).padStart(2, "0")).join("")
}

const digestHex = (digest: readonly [string, string]): string =>
  digest.map((half) => BigInt(half).toString(16).padStart(32, "0")).join("")

function summarise(proof: StoredProof, bh: string | null, pdf: boolean): InvoiceProof {
  const open = pdf || proof.attachment || proof.boundBody || proof.format ? pdfProofOpen(proof) : []
  const claim = proof.boundBody && open.length === 0
    ? readBoundClaim(proof.boundBody.root.publicInputs).range
    : foldClaims(proof.leaves.map((leaf) => leaf.claim))
  return {
    open,
    coversSignedBody: bh !== null && digestHex(claim.bodyDigest) === hex(bh),
    destination: finalizeDestination(claim.dest),
    senderCommit: claim.senderCommit ?? ZERO_FIELD,
    candidates: claim.candCount,
    minorUnits: claim.maxMinor,
    attachment: proof.attachment ?? null,
  }
}

/** The largest figure a proof published: the leaves' own, else the page proof's over a PDF. */
function provenMinor(proof: InvoiceProof): bigint | null {
  if (proof.candidates > 0) return BigInt(proof.minorUnits)
  const pages = closedPages(proof)
  return pages && pages.figures > 0 ? BigInt(pages.largest) : null
}

const RELOAD_PROVER = "Reload the extension in chrome://extensions, then reopen this pay page to use the updated PDF prover."
let proverReloadRequired = false
/** A deterministic preflight refusal cannot be repaired by changing proving transport. */
let proofUnavailable: string | null = null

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
    // Asked for again once asked for at all, and not while it runs.
    again.hidden = job === null
    again.disabled = proverReloadRequired || (job !== null && job.status !== "done" && job.status !== "failed")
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
    run.proof = proof
    if (proof.open.length)
      invoiceLane("stopped", `PDF proof incomplete. ${proof.open.join("; ")}`)
    else if (!proof.coversSignedBody)
      invoiceLane("stopped", "Invoice proof stopped: not the signed body")
    else if (pdf && !proof.attachment) {
      invoiceLane("stopped", "Invoice proof stopped: the PDF proof is missing")
    } else if (proof.attachment && attachmentOpen(proof.attachment).length > 0) {
      invoiceLane("stopped", `PDF proof incomplete. ${attachmentOpen(proof.attachment).join("; ")}`)
    } else invoiceLane("proved", `Invoice proved in ${took(job)}`)
    timings()
    maybePayout(id, verdict)
  }

  watchJob(id, (job) => void renderJob(job).finally(() => render(verdict)))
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

/** Retry with the circuits bundled in this extension, including when a service produced the old result. */
function wireProveAgain(id: string): void {
  const button = el("prove-again") as HTMLButtonElement
  if (proofUnavailable) {
    button.hidden = true
    button.disabled = true
    return
  }
  button.onclick = () => {
    button.disabled = true
    run.proof = null
    invoiceLane("running", "Invoice proving again in this browser")
    void writeProverConfig({ where: "local" })
      .then(() => requestCurrentProof(id, true))
      .catch((error: unknown) => {
        invoiceLane("stopped", `Invoice proof stopped: ${why(error)}`)
        button.disabled = proverReloadRequired
      })
      .finally(renderProvedStep)
  }
}

// ---- the press ----------------------------------------------------------------------------------

/**
 * The service and the proof run together; the payout waits on both. A service that is not there
 * is not a refusal: the payout is then proved over a delivery the page signs itself.
 */
function wirePay(id: string, verdict: MessageVerdict): void {
  const button = el("pay-service") as HTMLButtonElement
  if (!verdict.amount) return

  button.hidden = false
  wireProverWhere()
  wireProveAgain(id)
  renderProvedStep()

  button.onclick = () => {
    if (invoiceStopped() || run.paying) return
    run.pressed = true
    run.paying = true
    button.disabled = true
    button.textContent = "Paying…"
    void (async () => {
      try {
        await ensureProof(id)
      } catch (error) {
        invoiceLane("stopped", `Invoice proof stopped: ${why(error)}`)
        renderProvedStep()
        throw error
      }
      if (!run.route) await payThroughService(id, verdict)
      if (run.payout) {
        await handOffToWallet(id, run.payout, verdict)
        render(verdict)
      } else maybePayout(id, verdict)
    })().catch(retry).finally(() => {
      run.paying = false
      renderProvedStep()
    })
  }
}

/** The press can be taken again. */
function retry(): void {
  const button = el("pay-service") as HTMLButtonElement
  button.hidden = false
  button.disabled = invoiceStopped() || run.paying
  button.textContent = "Try again"
}

/** Nothing left for the press to do. */
function settle(): void {
  ;(el("pay-service") as HTMLButtonElement).hidden = true
}

/** File the message, quote it, and pay at the quoted ceiling. Every failure is stepped here. */
async function payThroughService(id: string, verdict: MessageVerdict): Promise<void> {
  const amount = verdict.amount!
  el("pay-service-link").hidden = true
  const say = (line: string) => step("created", "active", line)

  // Which chain this payment is made on. The escrow's terms are minted against it, so it is shown
  // before anything is signed rather than discovered when a claim will not verify.
  const network = await readNetwork()
  detailRow("Network", describeNetwork(network))

  try {
    say("Reading the message")
    const raw = await request({ type: "RAW_MESSAGE", id })
    run.raw = raw.base64

    say("Filing")
    await fileInvoice({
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
    const invoiceProof = quote.route === "wallet" ? await escrowProof(id, raw.base64) : undefined
    const created = await payInvoice({
      messageId: id,
      invoiced: { value: amount.value, currency: amount.currency },
      approvedMaxInput: quote.debit.max,
      ...(invoiceProof ? { invoiceProof } : {}),
    })

    run.created = created
    run.route = created.route === "bank" ? "bank" : "wallet"
    if (created.deposit) step("created", "done", "Transfer created, nothing sent yet")
    else {
      step("created", "done", "Escrow opened")
      // The service's own deposit funds the escrow in one tx, and answers once it has landed.
      const block = created.escrowTx?.block
      if (created.txHash) step("funded", "done", block ? `Escrow funded in block ${block}` : "Escrow funded")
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
    if (run.job?.status === "failed") throw new Error(`invoice proof stopped: ${run.job.error ?? "no reason given"}`)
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
    row(el("rows"), "Previous account", created.accountChanged.from.join(", ")).classList.add("warn")
  }
  if (created.funding) watchFunding(created)

  // The link a supplier opens. On the bank route there is none, by design.
  if (created.claim) {
    const url = created.claim.walletUrl
    el("pay-service-url").textContent = url
    ;(el("pay-service-open") as HTMLAnchorElement).href = url
    const copy = el("pay-service-copy")
    copy.onclick = () =>
      void navigator.clipboard.writeText(url).then(() => (copy.textContent = "Copied"))
    el("pay-service-link").hidden = false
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
 * The payout half, once the service has answered and the invoice proof has landed. It needs an
 * account on the invoice, because the commitment binds one.
 */
function maybePayout(id: string, verdict: MessageVerdict): void {
  render(verdict)
  if (run.route === null || run.route === "wallet" || !run.proof || run.payoutStarted) return
  if (run.proof.open.length || !run.proof.coversSignedBody) {
    step("funded", "failed", `Not sent: ${run.proof.open.join("; ") || "the proof does not cover the signed body"}`)
    return settle()
  }
  const destination = destinationOf(verdict)
  if (!destination || !verdict.amount) return settle()
  const proof = run.proof
  const amount = verdict.amount
  run.payoutStarted = true
  run.payoutError = null
  settle()

  const source = deliverySource()
  run.source = source.kind
  const started = Date.now()
  let stage: PayoutStage | null = null
  // Proving runs in bb.js's workers, so the clock keeps moving; solving does not.
  const say = () =>
    payoutLane("running", `Payout ${stage ? STAGES[stage] : "starting"}, ${elapsed(Date.now() - started)}`)
  say()
  render(verdict)
  const ticking = setInterval(say, 1000)

  void runPayout(
    {
      destination,
      amount: amount.value,
      currency: amount.currency,
      provenIbanHash: proof.destination.named ? proof.destination.hash : null,
      provenMinor: provenMinor(proof),
      source,
      ...(PINNED_THREADS !== undefined ? { threads: PINNED_THREADS } : {}),
    },
    async (next) => {
      stage = next
      say()
      await paint()
    },
  ).then(
    (result) => {
      clearInterval(ticking)
      run.payout = result
      payoutLane("proved", `Payout proved in ${elapsed(result.totalMs)}`)
      timings()
      render(verdict)
      void handOffToWallet(id, result, verdict).finally(() => render(verdict))
    },
    (error: unknown) => {
      clearInterval(ticking)
      run.payoutStarted = false
      run.payoutError = why(error)
      payoutLane("stopped", `Payout proof stopped: ${why(error)}`)
      render(verdict)
      retry()
    },
  )
}

/** Prepare the whole witness locally and keep it in the extension for the payer's wallet. */
async function handOffToWallet(id: string, payout: PayoutOutcome, verdict: MessageVerdict): Promise<void> {
  const created = run.created
  const deposit = created?.deposit
  if (!created || !deposit || !run.raw) return
  try {
    if (!payout.join.agrees) throw new Error(`The invoice and transfer disagree on the ${payout.join.on}`)
    if (payout.signedBy !== "Bridge") throw new Error("A bank payment needs Bridge's signed transfer")
    if (!payout.transfer) throw new Error("The payout proof has no verified transfer details")
    const destination = destinationOf(verdict)
    if (!destination || !verdict.amount || !verdict.payeeDomain)
      throw new Error("The invoice names no account or supplier to pay")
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
      payeeDomain: verdict.payeeDomain,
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
          payeeDomain: verdict.payeeDomain,
          destination,
          invoiced: { value: verdict.amount.value, currency: verdict.amount.currency.toUpperCase() },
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
    const url = clientHandoffUrl(link)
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
    retry()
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
      step("funded", "failed", `Bridge is short ${amount} ${currency.toUpperCase()}, so it has not paid yet`)
      return
    }
    if (!status.awaitingFunds) return
  }
}

/** Open the payer's wallet on its own origin, where the passkey is available. */
function showHandoffLink(url: string): void {
  el("pay-service-url").textContent = url
  ;(el("pay-service-open") as HTMLAnchorElement).href = url
  const copy = el("pay-service-copy")
  copy.onclick = () =>
    void navigator.clipboard.writeText(url).then(() => (copy.textContent = "Copied"))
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

  const paint = (choice: { name: NetworkName; nodeUrl: string }) => {
    try {
      note.textContent = describeNetwork(choice)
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
  ;(el("pay-service") as HTMLButtonElement).disabled = stopped || run.paying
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
  el("score").hidden = true
  el("missing").hidden = true
}

// ---- rows ---------------------------------------------------------------------------------------

type Mark = "proved" | "verified" | "read" | "pending" | "stand-in" | "failed"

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
