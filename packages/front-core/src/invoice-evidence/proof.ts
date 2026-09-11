/**
 * Local evidence -> the existing invoiceTree page witnesses and mail-core scorer.
 *
 * This is a proof preflight, NEVER a payment authorization. In particular, a SHA-256 match does
 * not prove a PDF.js item belongs to a circuit content stream. Both readers run over the same
 * immutable PDF and their complete money multisets must agree. Unique occurrences get semantic
 * links; repeated occurrences are refused rather than inventing item-to-byte provenance.
 * The normal signed-body/inflate/page/escrow verification remains mandatory downstream.
 */
import {
  type ClassifiedInvoiceEvidence,
  type InvoiceCandidate,
  type InvoiceEvidence,
  type SemanticClassification,
} from "@obsidion/core/types"
import {
  classifyInvoiceEvidence,
  validateClassifications,
  type InvoiceEvidenceClassifier,
} from "./classifier.js"
import { extractInvoiceEvidence } from "./extract.js"
import type { PdfOptions } from "./pdf.js"
import {
  ambiguous,
  candidates as referenceCandidates,
  classify,
  classifyCandidates,
  features,
  payoutInBody,
  preferredDestination,
} from "@obsidion/mail-core/invoice-scoring"

import type {
  InvoiceProofReader,
  InvoiceProofPlan as PagePlan,
  InvoiceProofCandidateRecord as CandidateRecord,
} from "@obsidion/core/types"

export type EvidenceIssue = { code: string; detail: string }
export type ProofCandidateLink = {
  candidateId: number
  /** One-based page; the record itself retains its original page-text offset. */
  page: number
  leaf: number
  recordIndex: number
  proofTextOffset: number
  /** Semantic occurrence equality, not a proven PDF.js item-to-content-stream byte map. */
  method: "unique-page-value"
}
export type InvoiceProofPreflight = {
  status: "proof-preflight" | "review-required"
  settlementAuthorized: false
  documentSha256: string
  classified: ClassifiedInvoiceEvidence
  issues: EvidenceIssue[]
  /** Every record from planPages, unchanged and in original page/leaf order, including on refusal. */
  records: CandidateRecord[]
  links: ProofCandidateLink[]
  /** Raw existing text-scorer result, retained for evaluation even when vetoed. */
  scorer: { amountMinor: string; currency: string; margin: number } | null
  /** The existing ranker over exact circuit records, only exposed after all preflight gates. */
  amount: { candidateId: number; minor: string; currency: string } | null
  /** Existing deterministic destination reader output; still requires the destination circuit. */
  destination: { candidateIds: number[]; kind: "iban" | "uk"; value: string } | null
  /** invoiceTree refscan is currently a stub. References remain unproved review metadata. */
  reference: { status: "unsupported"; candidateIds: number[] }
}

export type InvoicePreflightOptions = { model?: InvoiceEvidenceClassifier; pdf?: PdfOptions }

/** Browser composition root: the model sees the entire deterministic candidate set exactly once. */
export async function extractAndPreflightEvidence(
  input: Uint8Array,
  reader: InvoiceProofReader,
  options: InvoicePreflightOptions = {},
): Promise<InvoiceProofPreflight> {
  const pdf = new Uint8Array(input)
  const evidence = await extractInvoiceEvidence(pdf, options.pdf)
  const classified = await classifyInvoiceEvidence(evidence, options.model, options.pdf?.signal)
  return review(pdf, classified, reader)
}

/**
 * For persisted/untrusted DTOs: rebuilding is intentional. Comparing only a caller-supplied hash
 * would let the caller remove candidates, change values, replace contexts, or forge provenance.
 * Classifications are advisory and may veto; they never change a witness or a scorer weight.
 */
export async function preflightEvidence(
  input: Uint8Array,
  classified: ClassifiedInvoiceEvidence,
  reader: InvoiceProofReader,
  options: PdfOptions = {},
): Promise<InvoiceProofPreflight> {
  const pdf = new Uint8Array(input)
  const rebuilt = await extractInvoiceEvidence(pdf, options)
  const issues: EvidenceIssue[] = []
  if (canonical(rebuilt) !== canonical(classified.evidence)) {
    issues.push({
      code: "EVIDENCE_MISMATCH",
      detail: "Evidence does not match a complete re-extraction of these PDF bytes",
    })
  }
  return review(pdf, { ...classified, evidence: rebuilt }, reader, issues)
}

const CURRENCIES = new Set(["GBP", "USD", "EUR"])
const PAYABLE = new Set(["AMOUNT_DUE", "BALANCE_DUE"])
const ACCEPTABLE_AMOUNT = new Set([...PAYABLE, "INVOICE_TOTAL"])
const currencyCode = (packed: number): string =>
  String.fromCharCode((packed >>> 16) & 255, (packed >>> 8) & 255, packed & 255)

function canonical(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonical).join(",")}]`
  if (value && typeof value === "object") {
    return `{${Object.keys(value)
      .sort()
      .map((key) => `${JSON.stringify(key)}:${canonical((value as Record<string, unknown>)[key])}`)
      .join(",")}}`
  }
  return JSON.stringify(value) ?? "undefined"
}

function containsCandidate(container: InvoiceCandidate, candidate: InvoiceCandidate): boolean {
  return (candidate.spans ?? [candidate.span]).every((part) =>
    (container.spans ?? [container.span]).some(
      (outer) => outer.lineId === part.lineId && outer.start <= part.start && outer.end >= part.end,
    ),
  )
}

/** The parser deliberately over-includes identifier digits as amounts; only syntax excludes them. */
function paymentFigures(evidence: InvoiceEvidence): InvoiceCandidate[] {
  return evidence.candidates.filter((candidate) => {
    if (candidate.type !== "money") return false
    const line = evidence.lines.find((line) => line.id === candidate.span.lineId)!
    return !evidence.candidates.some((other) => {
      if (!containsCandidate(other, candidate)) return false
      if (other.type === "date" || other.type === "iban") return true
      const left = line.text.slice(0, other.span.start)
      if (other.type === "sort_code") return /\bsort\s*code\s*[:#]?\s*$/i.test(left)
      if (other.type === "account_number")
        return /\b(?:account\s*(?:number|no)|a\/c)\s*[:#]?\s*$/i.test(left)
      if (other.type === "reference")
        return /\b(?:invoice\s*(?:number|no\.?|#)|payment reference|reference|ref)\s*[:#]?\s*$/i.test(
          left,
        )
      return false
    })
  })
}

const PAYABLE_PHRASE =
  /\b(?:balance\s+due|amount\s+due|total\s+due|(?:amount|total|net)\s+payable|(?:outstanding|remaining)\s+balance|residual)\b/i

/**
 * A semantic model cannot erase an explicit payable declaration. A labelled row with multiple
 * figures is deliberately treated as ambiguous; this guard vetoes, it does not rank its values.
 * A standalone label above a value is also evidence, but a previous row containing its own value
 * must not relabel the following row (for example, "Balance Due £10.00" above "Tax £2.00").
 */
function explicitlyPayableFigures(
  evidence: InvoiceEvidence,
  figures: InvoiceCandidate[],
): InvoiceCandidate[] {
  return figures.filter((candidate) => {
    const context = evidence.contexts.find((item) => item.candidateId === candidate.id)!
    if (PAYABLE_PHRASE.test(context.sameLine)) return true
    if (!PAYABLE_PHRASE.test(context.above)) return false
    return !/\d/.test(context.above)
  })
}

/** Decimal normalization is evidence data, not a way to coerce unsupported syntax into witnesses. */
function supportedMinor(candidate: InvoiceCandidate): string | null {
  const raw = candidate.rawValue.trim()
  // The existing sweep accepts only positive figures with two decimal places and a nearby mark.
  if (/[−–—-]|[()]/u.test(raw) || !/(?:\.\d{2}|,\d{2})(?:\s*(?:GBP|USD|EUR|[£€$]))?$/u.test(raw))
    return null
  if (!/^\d+\.\d{2}$/.test(candidate.normalizedValue)) return null
  const [whole, fraction] = candidate.normalizedValue.split(".")
  return (BigInt(whole!) * 100n + BigInt(fraction!)).toString()
}

function pageText(plan: PagePlan): { page: number; text: string; start: number }[] {
  let start = 0
  return plan.pages.map((page) => {
    // The circuit's WinAnsi euro byte is 0x80; mapping it preserves all string indices.
    const text = page.leaves
      .map((leaf) =>
        Array.from(leaf.scan.text, (byte) =>
          byte === 0x80 ? "€" : String.fromCharCode(byte),
        ).join(""),
      )
      .join("")
    const result = { page: page.index + 1, text, start }
    start += text.length + 1
    return result
  })
}

async function review(
  pdf: Uint8Array,
  classified: ClassifiedInvoiceEvidence,
  reader: InvoiceProofReader,
  initialIssues: EvidenceIssue[] = [],
): Promise<InvoiceProofPreflight> {
  const { evidence } = classified
  const issues = [...initialIssues]
  const refuse = (code: string, detail: string) => {
    issues.push({ code, detail })
  }
  const result: InvoiceProofPreflight = {
    status: "review-required",
    settlementAuthorized: false,
    documentSha256: evidence.documentSha256,
    classified,
    issues,
    records: [],
    links: [],
    scorer: null,
    amount: null,
    destination: null,
    reference: {
      status: "unsupported",
      candidateIds: evidence.candidates.filter((c) => c.type === "reference").map((c) => c.id),
    },
  }
  let classifications: SemanticClassification[]
  try {
    classifications = validateClassifications(evidence, classified.classifications)
  } catch {
    refuse(
      "INVALID_CLASSIFICATIONS",
      "Classifier output must contain exactly one valid classification for every candidate",
    )
    return result
  }
  const labels = new Map(classifications.map((item) => [item.candidateId, item]))
  for (const issue of evidence.issues) refuse("EXTRACTION_UNSUPPORTED", issue)
  if (
    evidence.candidates.some(
      (c) =>
        c.type === "date" &&
        !/^\d{4}-\d{2}-\d{2}$/.test(c.normalizedValue) &&
        !/\bsort\s*code\s*[:#]?\s*$/i.test(
          evidence.lines.find((l) => l.id === c.span.lineId)!.text.slice(0, c.span.start),
        ),
    )
  ) {
    refuse("DATE_AMBIGUOUS", "A date has an invalid or ambiguous calendar interpretation")
  }
  // Generic references are ambiguous; model labels cannot suppress this deterministic veto.
  if (evidence.lines.some((line) => /\b(?:reference|ref)\b/i.test(line.text))) {
    refuse(
      "REFERENCE_UNSUPPORTED",
      "The invoice names a reference that the current PDF reference circuit cannot prove",
    )
  }
  const currencies = new Set(
    evidence.candidates.filter((c) => c.type === "currency").map((c) => c.normalizedValue),
  )
  if (currencies.size !== 1 || !CURRENCIES.has([...currencies][0]!)) {
    refuse(
      "CURRENCY_AMBIGUOUS",
      "The complete document must name exactly one supported, unambiguous currency",
    )
  }
  const currency = [...currencies][0] ?? ""
  const figures = paymentFigures(evidence)
  const explicitlyDue = explicitlyPayableFigures(evidence, figures)
  if (new Set(explicitlyDue.map((c) => c.normalizedValue)).size > 1) {
    refuse("DOCUMENT_CONFLICT", "The PDF explicitly names multiple different payable amounts")
  }
  const minors = new Map<number, string>()
  for (const figure of figures) {
    const minor = supportedMinor(figure)
    if (minor === null)
      refuse(
        "PAYMENT_SYNTAX_UNSUPPORTED",
        `Candidate ${figure.id} is outside the existing positive two-decimal proof syntax`,
      )
    else minors.set(figure.id, minor)
    // Parenthesized/negative signs can be separate text tokens outside the enumerator's span.
    const line = evidence.lines.find((line) => line.id === figure.span.lineId)?.text ?? ""
    if (
      /[-−–—(]\s*$/u.test(line.slice(0, figure.span.start)) ||
      /^\s*\)/u.test(line.slice(figure.span.end))
    ) {
      refuse(
        "PAYMENT_SYNTAX_UNSUPPORTED",
        `Candidate ${figure.id} has a negative or accounting-sign context`,
      )
    }
  }

  let plan: PagePlan
  try {
    plan = await reader.read(pdf)
  } catch {
    refuse("PROOF_READER_UNSUPPORTED", "The existing page proof reader could not plan this PDF")
    return result
  }
  for (const detail of plan.open) refuse("PROOF_READER_UNSUPPORTED", detail)
  if (
    plan.pages.length !== evidence.pages.length ||
    plan.pages.some((p) => !evidence.pages.some((e) => e.page === p.index + 1))
  ) {
    refuse(
      "PAGE_SET_MISMATCH",
      "Layout and proof readers did not traverse the same complete page set",
    )
  }
  if (plan.pages.some((page) => page.leaves.some((leaf) => leaf.scan.unmapped > 0))) {
    refuse("UNMAPPED_PROOF_TEXT", "The proof reader encountered unmapped glyphs")
  }
  const pages = pageText(plan)
  const proofText = pages.map((p) => p.text).join("\n")
  const located = plan.pages.flatMap((page) =>
    page.leaves.flatMap((leaf) =>
      leaf.candidates.map((record) => ({
        record,
        page: page.index + 1,
        leaf: leaf.scan.index,
      })),
    ),
  )
  result.records = located.map((item) => item.record)
  if (result.records.length > reader.maxCandidates)
    refuse("PROOF_CAPACITY", "The complete candidate set exceeds the existing escrow capacity")
  const keys = new Map<string, typeof located>()
  for (const item of located) {
    const key = `${item.page}:${currencyCode(item.record.currency)}:${item.record.minor}`
    keys.set(key, [...(keys.get(key) ?? []), item])
  }
  const figureKeys = new Map<string, InvoiceCandidate[]>()
  for (const figure of figures) {
    const minor = minors.get(figure.id)
    if (minor === undefined) continue
    const key = `${figure.page}:${currency}:${minor}`
    figureKeys.set(key, [...(figureKeys.get(key) ?? []), figure])
  }
  for (const key of new Set([...keys.keys(), ...figureKeys.keys()])) {
    const proof = keys.get(key) ?? []
    const layout = figureKeys.get(key) ?? []
    if (proof.length !== layout.length)
      refuse(
        "CANDIDATE_SET_MISMATCH",
        `Layout and proof readers disagree on the full occurrence count for ${key}`,
      )
    else if (proof.length !== 1)
      refuse(
        "PROVENANCE_AMBIGUOUS",
        `Repeated amount occurrences cannot be uniquely linked for ${key}`,
      )
    else {
      const item = proof[0]!
      result.links.push({
        candidateId: layout[0]!.id,
        page: item.page,
        leaf: item.leaf,
        recordIndex: located.indexOf(item),
        proofTextOffset: item.record.offset,
        method: "unique-page-value",
      })
    }
  }

  const found = referenceCandidates(proofText)
  const rawPick = classify(proofText)
  result.scorer = rawPick && {
    amountMinor: rawPick.cents.toString(),
    currency: rawPick.currency,
    margin: rawPick.margin,
  }
  // The existing reference and page sweep have different syntax/vocabulary. Keep exact records;
  // refuse coverage/winner disagreements instead of patching labels or dropping losing figures.
  const recordCandidates = located.map((item) => ({
    offset: (pages.find((page) => page.page === item.page)?.start ?? 0) + item.record.offset,
    cents: item.record.minor,
    currency: currencyCode(item.record.currency),
  }))
  if (
    canonical(found.map((c) => [c.cents.toString(), c.currency])) !==
    canonical(recordCandidates.map((c) => [c.cents.toString(), c.currency]))
  ) {
    refuse(
      "SCORER_SET_MISMATCH",
      "The existing text scorer and page sweep do not see the same complete ordered values",
    )
  }
  const circuitPick = classifyCandidates(recordCandidates, (index) => ({
    ...features(proofText, recordCandidates, index),
    label: result.records[index]!.labelBiased - reader.labelBias,
    emph: result.records[index]!.emph ? 1 : 0,
  }))
  if (!rawPick || !circuitPick || ambiguous(rawPick) || ambiguous(circuitPick)) {
    refuse("SCORER_AMBIGUOUS", "An existing scorer finds no sufficiently separated payable amount")
  } else if (rawPick.cents !== circuitPick.cents || rawPick.currency !== circuitPick.currency) {
    refuse(
      "SCORER_CONFLICT",
      "The existing text scorer and exact circuit-record scorer select different amounts",
    )
  }
  if (
    circuitPick &&
    explicitlyDue.some((candidate) => minors.get(candidate.id) !== circuitPick.cents.toString())
  ) {
    refuse(
      "DOCUMENT_CONFLICT",
      "The existing scorer's selection disagrees with an explicit payable amount in the PDF",
    )
  }
  const winnerLinks = result.links.filter(
    (link) => result.records[link.recordIndex]!.minor === circuitPick?.cents,
  )
  const winner = winnerLinks.length === 1 ? winnerLinks[0] : undefined
  if (
    !winner ||
    !ACCEPTABLE_AMOUNT.has(labels.get(winner.candidateId)?.label ?? "") ||
    labels.get(winner.candidateId)?.abstained
  ) {
    refuse(
      "SEMANTIC_VETO",
      "The classifier does not unambiguously corroborate the existing scorer's occurrence",
    )
  }
  const due = figures.filter((c) => PAYABLE.has(labels.get(c.id)?.label ?? ""))
  if (
    due.some(
      (c) => labels.get(c.id)?.abstained || minors.get(c.id) !== circuitPick?.cents.toString(),
    )
  ) {
    refuse(
      "SEMANTIC_CONFLICT",
      "A candidate classified as payable disagrees with the existing scorer",
    )
  }
  if (
    !due.length &&
    new Set(
      figures
        .filter((c) => labels.get(c.id)?.label === "INVOICE_TOTAL")
        .map((c) => minors.get(c.id)),
    ).size > 1
  ) {
    refuse("SEMANTIC_CONFLICT", "Multiple distinct invoice totals require review")
  }

  const bankCandidates = evidence.candidates.filter((c) => {
    if (c.type === "iban") return true
    if (c.type !== "sort_code" && c.type !== "account_number") return false
    // Grouped account digits inside an IBAN, date or monetary figure are retained for the model
    // but are not separate banking syntax. Explicit banking labels override that exclusion.
    const left = evidence.lines.find((l) => l.id === c.span.lineId)!.text.slice(0, c.span.start)
    if (/\b(?:sort\s*code|account\s*(?:number|no)|a\/c)\s*[:#]?\s*$/i.test(left)) return true
    return !evidence.candidates.some(
      (other) => ["iban", "date", "money"].includes(other.type) && containsCandidate(other, c),
    )
  })
  for (const type of ["iban", "sort_code", "account_number"] as const) {
    const values = new Set(
      bankCandidates
        .filter((c) => c.type === type)
        .map((c) => c.normalizedValue.replace(/[ -]/g, "")),
    )
    if (values.size > 1)
      refuse("ACCOUNT_AMBIGUOUS", `The complete candidate set contains conflicting ${type} values`)
  }
  const hints = payoutInBody(proofText)
  const selected = hints && preferredDestination(hints, currency)
  let destination: InvoiceProofPreflight["destination"] = null
  if (selected && "iban" in selected) {
    const matches = bankCandidates.filter(
      (c) => c.type === "iban" && c.normalizedValue.replace(/[ -]/g, "") === selected.iban!.value,
    )
    if (
      matches.length &&
      matches.every(
        (c) => labels.get(c.id)?.label === "PAYMENT_IBAN" && !labels.get(c.id)?.abstained,
      )
    ) {
      destination = {
        kind: "iban",
        value: selected.iban.value,
        candidateIds: matches.map((c) => c.id),
      }
    }
  } else if (selected && "ukAccount" in selected) {
    const { sortCode, accountNumber } = selected.ukAccount
    const sorts = bankCandidates.filter(
      (c) =>
        c.type === "sort_code" &&
        c.normalizedValue.replace(/[ -]/g, "") === sortCode.replace(/-/g, ""),
    )
    const accounts = bankCandidates.filter(
      (c) =>
        c.type === "account_number" && c.normalizedValue.replace(/[ -]/g, "") === accountNumber,
    )
    if (
      sorts.length &&
      accounts.length &&
      sorts.every(
        (c) => labels.get(c.id)?.label === "PAYMENT_SORT_CODE" && !labels.get(c.id)?.abstained,
      ) &&
      accounts.every(
        (c) => labels.get(c.id)?.label === "PAYMENT_ACCOUNT_NUMBER" && !labels.get(c.id)?.abstained,
      )
    ) {
      destination = {
        kind: "uk",
        value: `${sortCode.replace(/-/g, "")}:${accountNumber}`,
        candidateIds: [...sorts, ...accounts].map((c) => c.id),
      }
    }
  }
  if (!destination)
    refuse(
      "DESTINATION_UNSUPPORTED",
      "Existing destination reader and classified invoice candidates do not identify one supported account",
    )
  if (!issues.length && circuitPick && winner && destination) {
    result.status = "proof-preflight"
    result.amount = {
      candidateId: winner.candidateId,
      minor: circuitPick.cents.toString(),
      currency: circuitPick.currency,
    }
    result.destination = destination
  }
  return result
}
