/**
 * The payment page, opened from the card's Pay button.
 *
 * It re-verifies rather than taking anything from the card: the card lives in a Gmail tab, and a
 * page that trusted a number handed to it through a URL would be trusting the page it came from.
 * The message id is the only thing that crosses, and it is an identifier, not content.
 *
 * The tree is not proved here. This page asks for it and watches; the work runs in the offscreen
 * document, which is not a tab and outlives every one of them. So the button starts a proof, the
 * reader can close the page, and reopening it reattaches to a run in progress or shows the proof
 * that finished while they were away. Everything the leaves settled is read back out of
 * `chrome.storage`, which is the only thing both the document and this page can reach.
 *
 * The payout half is proved in the page. It is one circuit and about a minute, and nothing outlives
 * the press, so there is nothing to reattach to.
 *
 * Both are buttons rather than work the page starts on load: between them they pull a 64 MiB CRS
 * and then take minutes.
 */

import { foldClaims } from "../prove/tree/claim"
import { finalizeDestination } from "../pay/destination"
import { formatMinorUnits } from "../pay/money"
import type { Join } from "../pay/join"
import { runStandInPayout, type PayoutStage, type StandInPayout } from "./payout"
import { readEnv, readResult, type ProofJob, type StoredProof } from "../prove/queue/store"
import { proofLine, watchJob } from "../prove/queue/watch"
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
    // The figure and where it was read leads, because the two together are what a payer checks
    // against the document in front of them. `#title` carries the amount as well, and a reader
    // comparing a total against an invoice should not have to take it out of a heading.
    add(rows, "Amount", `${verdict.amount.currency} ${verdict.amount.value}`)
    add(rows, "Read from", SOURCE[verdict.amount.source])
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
 * Where a figure was read.
 *
 * A total lifted out of an attachment and one decoded from the body are the same number and not the
 * same claim, and the reader is the one holding the document that settles it.
 */
const SOURCE: Record<"text" | "pdf", string> = {
  text: "the message body",
  pdf: "the attached PDF",
}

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

  const render = async (job: ProofJob | null): Promise<void> => {
    if (job === null || job.status === "failed") {
      button.hidden = false
      button.disabled = false
      button.textContent = job === null ? "Prove this invoice" : "Try again"
      status.textContent = job === null ? await ready() : proofLine(job)
      return
    }

    button.hidden = true
    if (job.status !== "done") {
      status.textContent = `${proofLine(job)}. This keeps going if you close the page.`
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
    status.textContent = `${(proof.totalMs / 1000).toFixed(
      1,
    )}s, entirely in this browser. ${kept} KB kept here.`
    const summary = summarise(proof, verdict.bodyHash)
    show(rows, summary, verdict)
    offerPayout(summary, verdict)
  }

  // The document writes through the worker, and both write here, so this is what a page watches.
  // It is also how a page opened after the fact reattaches to a run it never started.
  watchJob(id, (job) => void render(job))

  button.onclick = () => {
    button.disabled = true
    status.textContent = "Reading the bytes the signature covers…"
    void request({ type: "PROVE_START", id }).catch((error: unknown) => {
      button.disabled = false
      status.textContent = detail(error)
    })
  }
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

/**
 * The payout half, offered once the leaves have landed.
 *
 * It needs an IBAN, because the stand-in signs a SEPA delivery and a UK pair is not one. The
 * account it joins on is the leaves' own where they published one, and the printed account hashed
 * here where they did not; the rows say which, because the two are not the same claim.
 *
 * `render` runs on every storage change, so the wiring is done once and the press is what starts a
 * minute of Ed25519.
 */
function offerPayout(proof: InvoiceProof, verdict: MessageVerdict): void {
  const button = el("payout") as HTMLButtonElement
  const status = el("payout-status")
  const rows = el("payout-rows")
  if (button.dataset.wired === "yes") return
  button.dataset.wired = "yes"
  el("standin").hidden = false

  const iban = verdict.iban
  if (!iban || !verdict.amount) {
    status.textContent = iban
      ? "The invoice names no total, so there is nothing to pay."
      : "The payout half signs a SEPA delivery, and this invoice names no IBAN."
    return
  }
  const amount = verdict.amount

  button.hidden = false
  status.textContent = "The signature is verified inside the proof, which takes about a minute."

  button.onclick = () => {
    button.hidden = true
    const started = Date.now()
    let stage = "Starting"
    const say = () => {
      status.textContent = `${stage}, ${((Date.now() - started) / 1000).toFixed(0)}s`
    }
    // The prove step runs in bb.js's workers, so a second hand keeps moving through it. Solving the
    // witness does not, which is why each stage is named before it takes the thread.
    const ticking = setInterval(say, 1000)

    void runStandInPayout(
      {
        iban,
        amount: amount.value,
        currency: amount.currency,
        provenIbanHash:
          proof.destination.named && proof.destination.via === "IBAN"
            ? proof.destination.hash
            : null,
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
        status.textContent = `${(result.totalMs / 1000).toFixed(1)}s, entirely in this browser.`
        showPayout(rows, result)
      },
      (error: unknown) => {
        clearInterval(ticking)
        status.textContent = `The payout proof stopped: ${detail(error)}`
        button.hidden = false
        button.textContent = "Try again"
      },
    )
  }
}

/** Pins bb.js's pool the way `prove.html?threads=` does, so a measurement is comparable. */
const PINNED_THREADS = Number(new URLSearchParams(location.search).get("threads")) || undefined

const STAGES: Record<PayoutStage, string> = {
  signing: "Signing a stand-in delivery",
  reading: "Reading it the way the circuit will",
  loading: "Loading the payout circuit",
  executing: "Solving the witness",
  proving: "Proving the signature inside the circuit",
  verifying: "Verifying the proof",
}

/** One frame, so a status written before a blocking stage is on screen when it starts. */
const paint = (): Promise<void> =>
  new Promise((resolve) => requestAnimationFrame(() => setTimeout(resolve, 0)))

/** The order `join` checks in. Past the one that disagreed, nothing was compared. */
const JOINED = ["account", "currency", "amount"] as const

function joined(verdict: Join, field: (typeof JOINED)[number], agreed: string): string {
  if (verdict.agrees) return agreed
  if (verdict.on === field) {
    return `DISAGREES: the invoice says ${verdict.invoice}, the payout says ${verdict.payout}`
  }
  return JOINED.indexOf(field) > JOINED.indexOf(verdict.on)
    ? `not compared: the ${verdict.on} disagreed first`
    : agreed
}

const asHex = (value: bigint): string => `0x${value.toString(16)}`

const secs = (ms: number): string => `${(ms / 1000).toFixed(1)}s`

/** What the payout proof publishes, and the three values it is held against. */
function showPayout(list: HTMLElement, result: StandInPayout): void {
  const { proof, invoice } = result
  list.replaceChildren()

  // First, and in these words, because everything under it reads as evidence about a provider
  // otherwise. The key is this browser's, so the proof says nothing about DUE.
  add(list, "Delivery", "SIGNED HERE, NOT BY DUE")
  add(list, "Its key", `${asHex(proof.dueKeyHash)}, this browser's own due_key_hash`)
  // Not an identifier for this payment, and not shown as one: a provider reissues an address once
  // its transfer expires, and the escrow nullifies the hash, so the second one to arrive is refused.
  add(list, "Deposit address", `${result.depositAddress}, where the payment is sent`)
  add(list, "Deposit hash", `${asHex(proof.depositAddressHash)}, settles one invoice and no more`)
  add(list, "It pays", formatMinorUnits(proof.amountMinor, proof.currency))
  add(list, "To account", asHex(proof.ibanHash))
  add(
    list,
    "Invoice account",
    invoice.accountProven
      ? `${asHex(invoice.ibanHash)}, published by the leaves`
      : `${asHex(invoice.ibanHash)}, hashed here from the printed account`,
  )

  add(list, "Account", joined(result.join, "account", "agrees"))
  add(list, "Currency", joined(result.join, "currency", "agrees"))
  add(list, "Amount", joined(result.join, "amount", "agrees"))
  add(
    list,
    "Timing",
    `execute ${secs(proof.executeMs)}, prove ${secs(proof.proveMs)}, verify ${secs(
      proof.verifyMs,
    )}`,
  )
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
