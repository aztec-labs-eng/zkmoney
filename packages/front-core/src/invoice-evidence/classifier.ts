import type {
  CandidateContext,
  CandidateType,
  ClassifiedInvoiceEvidence,
  InvoiceCandidate,
  InvoiceEvidence,
  SemanticClassification,
  SemanticLabel,
} from "@obsidion/core/types"

export interface InvoiceEvidenceClassifier {
  readonly id: string
  /** Receives the complete frozen evidence batch. Returns only IDs and semantic labels/scores. */
  classify(
    input: { candidates: readonly InvoiceCandidate[]; contexts: readonly CandidateContext[] },
    signal?: AbortSignal,
  ): Promise<SemanticClassification[]>
}

export const SEMANTIC_LABELS: Readonly<Record<CandidateType, readonly SemanticLabel[]>> = {
  money: [
    "AMOUNT_DUE",
    "BALANCE_DUE",
    "INVOICE_TOTAL",
    "SUBTOTAL",
    "TAX",
    "DISCOUNT",
    "CREDIT",
    "AMOUNT_PAID",
    "SHIPPING",
    "FEE",
    "LINE_TOTAL",
    "OTHER_AMOUNT",
    "IRRELEVANT",
  ],
  currency: ["INVOICE_CURRENCY", "OTHER_CURRENCY", "IRRELEVANT"],
  iban: ["PAYMENT_IBAN", "OTHER_IBAN", "IRRELEVANT"],
  sort_code: ["PAYMENT_SORT_CODE", "OTHER_SORT_CODE", "IRRELEVANT"],
  account_number: ["PAYMENT_ACCOUNT_NUMBER", "OTHER_ACCOUNT_NUMBER", "IRRELEVANT"],
  reference: ["INVOICE_NUMBER", "PAYMENT_REFERENCE", "OTHER_REFERENCE", "IRRELEVANT"],
  date: ["INVOICE_DATE", "DUE_DATE", "OTHER_DATE", "IRRELEVANT"],
  name: ["SUPPLIER_NAME", "CUSTOMER_NAME", "BANK_NAME", "OTHER_NAME", "IRRELEVANT"],
}

const PHRASES: Partial<Record<SemanticLabel, RegExp>> = {
  AMOUNT_DUE: /\b(?:amount due|total due|amount payable|total payable|net payable)\b/i,
  BALANCE_DUE: /\b(?:balance due|outstanding balance|remaining balance)\b/i,
  INVOICE_TOTAL: /\b(?:invoice total|grand total|gross total|total)\b/i,
  SUBTOTAL: /\b(?:sub[ -]?total|net total|total before tax|total excluding tax)\b/i,
  TAX: /\b(?:vat|tax)\b/i,
  DISCOUNT: /\bdiscount\b/i,
  CREDIT: /\bcredit\b/i,
  AMOUNT_PAID:
    /\b(?:amount paid|deposit received|deposit paid|prepayment|paid to date|payment received)\b/i,
  SHIPPING: /\b(?:shipping|delivery|freight)\b/i,
  FEE: /\b(?:fee|fees|surcharge)\b/i,
  LINE_TOTAL: /\b(?:line total|item total|extended price)\b/i,
  PAYMENT_IBAN: /\biban\b/i,
  PAYMENT_SORT_CODE: /\bsort\s*code\b/i,
  PAYMENT_ACCOUNT_NUMBER: /\b(?:account\s*(?:number|no)|a\/c)\b/i,
  INVOICE_NUMBER: /\b(?:invoice\s*(?:number|no\.?|#)|invoice|inv)\b/i,
  PAYMENT_REFERENCE: /\b(?:payment reference|remittance reference|reference|ref)\b/i,
  INVOICE_DATE: /\b(?:invoice date|date issued|issue date|date)\b/i,
  DUE_DATE: /\b(?:due date|pay by|payment due)\b/i,
  SUPPLIER_NAME: /\b(?:supplier|seller|from|account name|beneficiary)\b/i,
  CUSTOMER_NAME: /\b(?:customer|bill to|billed to|buyer)\b/i,
  BANK_NAME: /\bbank(?: name)?\b/i,
}

const FALLBACK: Record<CandidateType, SemanticLabel> = {
  money: "OTHER_AMOUNT",
  currency: "OTHER_CURRENCY",
  iban: "OTHER_IBAN",
  sort_code: "OTHER_SORT_CODE",
  account_number: "OTHER_ACCOUNT_NUMBER",
  reference: "OTHER_REFERENCE",
  date: "OTHER_DATE",
  name: "OTHER_NAME",
}

/** Hand-seeded sparse linear semantic baseline. No training or accuracy calibration is claimed. */
export const localBaselineClassifier: InvoiceEvidenceClassifier = {
  id: "invoice-semantic-linear-baseline-v1",
  async classify({ candidates, contexts }, signal) {
    const byId = new Map(contexts.map((c) => [c.candidateId, c]))
    return candidates.map((candidate) => {
      signal?.throwIfAborted()
      const context = byId.get(candidate.id)
      if (!context) throw new Error("Missing candidate context")
      const scores = SEMANTIC_LABELS[candidate.type].map((label) => {
        let score = label === FALLBACK[candidate.type] ? 1 : 0
        const phrase = PHRASES[label]
        if (phrase) {
          const left = phrase.exec(context.left)
          const right = phrase.exec(context.right)
          if (left) score += 4 + Math.min(left[0].length, 30) / 10
          if (right) score += 3 + Math.min(right[0].length, 30) / 10
          if (!context.left && phrase.test(context.above)) score += 2
          // Layout is a weak semantic feature; it never changes an amount or circuit weight.
          if (score >= 3)
            score +=
              Number(context.bold === true) / 10 + Number((context.fontRelative ?? 1) > 1.1) / 10
        }
        if (label === "INVOICE_CURRENCY" && /\d/.test(context.sameLine)) score += 5
        if (
          label === "SUPPLIER_NAME" &&
          !context.left &&
          context.bbox.y < 0.2 &&
          /\b(?:Ltd|Limited|Inc|LLC)\b/i.test(candidate.rawValue)
        )
          score += 3
        return { label, score: Number(score.toFixed(6)) }
      })
      const ranked = [...scores].sort((a, b) => b.score - a.score)
      const abstained = ranked[0].score < 3 || ranked[0].score - ranked[1].score < 0.25
      return {
        candidateId: candidate.id,
        label: abstained ? FALLBACK[candidate.type] : ranked[0].label,
        scores,
        abstained,
      }
    })
  },
}

const object = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value)
const exactKeys = (value: Record<string, unknown>, keys: readonly string[]) =>
  Object.keys(value).length === keys.length && Object.keys(value).every((k) => keys.includes(k))

/** Reject incomplete batches, fabricated IDs/values, foreign labels and non-finite scores. */
export function validateClassifications(
  evidence: InvoiceEvidence,
  output: unknown,
): SemanticClassification[] {
  if (!Array.isArray(output) || output.length !== evidence.candidates.length)
    throw new Error("Classifier omitted or added candidates")
  const candidates = new Map(evidence.candidates.map((c) => [c.id, c]))
  const seen = new Set<number>()
  const validated: SemanticClassification[] = []
  for (const result of output) {
    if (
      !object(result) ||
      !exactKeys(result, ["candidateId", "label", "scores", "abstained"]) ||
      !Number.isSafeInteger(result.candidateId)
    )
      throw new Error("Invalid classifier record")
    const id = result.candidateId as number
    const candidate = candidates.get(id)
    if (!candidate || seen.has(id)) throw new Error("Classifier invented or duplicated a candidate")
    const allowed = SEMANTIC_LABELS[candidate.type]
    if (
      !allowed.includes(result.label as SemanticLabel) ||
      typeof result.abstained !== "boolean" ||
      !Array.isArray(result.scores) ||
      result.scores.length !== allowed.length
    )
      throw new Error("Invalid classifier label set")
    const labels = new Set<SemanticLabel>()
    const scores = result.scores.map((entry: unknown) => {
      if (
        !object(entry) ||
        !exactKeys(entry, ["label", "score"]) ||
        !allowed.includes(entry.label as SemanticLabel) ||
        typeof entry.score !== "number" ||
        !Number.isFinite(entry.score) ||
        labels.has(entry.label as SemanticLabel)
      )
        throw new Error("Invalid classifier score")
      labels.add(entry.label as SemanticLabel)
      return { label: entry.label as SemanticLabel, score: entry.score }
    })
    seen.add(id)
    validated.push({
      candidateId: id,
      label: result.label as SemanticLabel,
      scores,
      abstained: result.abstained,
    })
  }
  return validated.sort((a, b) => a.candidateId - b.candidateId)
}

function freeze<T>(value: T): T {
  if (value && typeof value === "object" && !Object.isFrozen(value)) {
    Object.values(value).forEach(freeze)
    Object.freeze(value)
  }
  return value
}

export async function classifyInvoiceEvidence(
  evidence: InvoiceEvidence,
  model: InvoiceEvidenceClassifier = localBaselineClassifier,
  signal?: AbortSignal,
): Promise<ClassifiedInvoiceEvidence> {
  signal?.throwIfAborted()
  const snapshot = structuredClone(evidence)
  if (
    new Set(snapshot.candidates.map((c) => c.id)).size !== snapshot.candidates.length ||
    snapshot.contexts.length !== snapshot.candidates.length ||
    snapshot.contexts.some((c, i) => c.candidateId !== snapshot.candidates[i].id)
  )
    throw new Error("Invalid evidence/context batch")
  // The model receives a frozen copy: mutating it cannot alter evidence or the caller's object.
  const input = freeze(
    structuredClone({ candidates: snapshot.candidates, contexts: snapshot.contexts }),
  )
  const output = await model.classify(input, signal)
  signal?.throwIfAborted()
  return {
    evidence: snapshot,
    model: model.id,
    classifications: validateClassifications(snapshot, output),
  }
}
