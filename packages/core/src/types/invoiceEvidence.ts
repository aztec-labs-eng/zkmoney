/** Local evidence DTOs. None of these types authorizes a payment. */
export type BoundingBox = { x: number; y: number; width: number; height: number }
export type PdfToken = BoundingBox & {
  id: number
  /** One-based page, top-left coordinates normalized by page width/height. */
  page: number
  text: string
  fontSize?: number
  bold?: boolean
  source: {
    documentSha256: string
    pageRef: { num: number; gen: number } | null
    /** PDF.js item and UTF-16 span, NOT a proof content-stream byte offset. */
    itemIndex: number
    charStart: number
    charEnd: number
    fontName: string
    transform: number[]
  }
}
export type CandidateType =
  | "money"
  | "currency"
  | "iban"
  | "sort_code"
  | "account_number"
  | "reference"
  | "date"
  | "name"
export type InvoiceCandidate = {
  id: number
  type: CandidateType
  rawValue: string
  normalizedValue: string
  tokenIds: number[]
  page: number
  bbox: BoundingBox
  /** UTF-16 span in deterministic line text, never a proof byte offset. */
  span: { lineId: number; start: number; end: number }
  /** Exact ordered source segments for a wrapped value. `span` equals the first segment. */
  spans?: { lineId: number; start: number; end: number }[]
}
export type InvoiceLine = {
  id: number
  page: number
  text: string
  bbox: BoundingBox
  tokens: { tokenId: number; start: number; end: number }[]
}
export type CandidateContext = {
  candidateId: number
  type: CandidateType
  value: string
  sameLine: string
  left: string
  right: string
  above: string
  below: string
  page: number
  bbox: BoundingBox
  fontSize: number | null
  fontRelative: number | null
  bold: boolean | null
  text: string
}
export type SemanticLabel =
  | "AMOUNT_DUE"
  | "BALANCE_DUE"
  | "INVOICE_TOTAL"
  | "SUBTOTAL"
  | "TAX"
  | "DISCOUNT"
  | "CREDIT"
  | "AMOUNT_PAID"
  | "SHIPPING"
  | "FEE"
  | "LINE_TOTAL"
  | "OTHER_AMOUNT"
  | "IRRELEVANT"
  | "PAYMENT_IBAN"
  | "OTHER_IBAN"
  | "PAYMENT_SORT_CODE"
  | "OTHER_SORT_CODE"
  | "PAYMENT_ACCOUNT_NUMBER"
  | "OTHER_ACCOUNT_NUMBER"
  | "INVOICE_NUMBER"
  | "PAYMENT_REFERENCE"
  | "OTHER_REFERENCE"
  | "INVOICE_DATE"
  | "DUE_DATE"
  | "OTHER_DATE"
  | "SUPPLIER_NAME"
  | "CUSTOMER_NAME"
  | "BANK_NAME"
  | "OTHER_NAME"
  | "INVOICE_CURRENCY"
  | "OTHER_CURRENCY"
export type SemanticClassification = {
  candidateId: number
  label: SemanticLabel
  /** Advisory logits, not circuit weights or calibrated probabilities. */
  scores: { label: SemanticLabel; score: number }[]
  abstained: boolean
}
export type InvoiceEvidence = {
  version: 1
  documentSha256: string
  byteLength: number
  parser: string
  pages: { page: number; width: number; height: number; rotation: number }[]
  tokens: PdfToken[]
  lines: InvoiceLine[]
  candidates: InvoiceCandidate[]
  contexts: CandidateContext[]
  issues: string[]
}
export type ClassifiedInvoiceEvidence = {
  evidence: InvoiceEvidence
  model: string
  classifications: SemanticClassification[]
}

/** Structural public seam for the repository's existing proof reader, not a replacement witness. */
export type InvoiceProofCandidateRecord = {
  offset: number
  minor: bigint
  currency: number
  labelBiased: number
  emph: boolean
}
export type InvoiceProofPlan = {
  pages: {
    index: number
    leaves: {
      candidates: InvoiceProofCandidateRecord[]
      scan: { text: Uint8Array; unmapped: number; index: number }
    }[]
  }[]
  open: string[]
}
export type InvoiceProofReader = {
  read: (pdf: Uint8Array) => Promise<InvoiceProofPlan>
  maxCandidates: number
  labelBias: number
}
