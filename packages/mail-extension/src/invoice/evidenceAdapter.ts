/** Composition glue: existing page witnesses feed the shared evidence review policy unchanged. */
import {
  extractAndPreflightEvidence,
  preflightEvidence,
  type ClassifiedInvoiceEvidence,
  type InvoicePreflightOptions,
  type PdfOptions,
} from "@obsidion/front-core/invoice-evidence"
import { planPages } from "../prove/attachment"
import { MAX_CANDIDATES } from "../prove/tree/constants"
import { LABEL_BIAS } from "../prove/tree/sweep"
export type { InvoiceProofPreflight } from "@obsidion/front-core/invoice-evidence"
const reader = { read: planPages, maxCandidates: MAX_CANDIDATES, labelBias: LABEL_BIAS }
export const extractAndPreflightInvoice = (
  pdf: Uint8Array,
  options: InvoicePreflightOptions = {},
) => extractAndPreflightEvidence(pdf, reader, options)
export const preflightInvoiceEvidence = (
  pdf: Uint8Array,
  classified: ClassifiedInvoiceEvidence,
  options: PdfOptions = {},
) => preflightEvidence(pdf, classified, reader, options)
