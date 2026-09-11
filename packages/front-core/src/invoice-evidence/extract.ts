import type { InvoiceEvidence } from "@obsidion/core/types"
import { enumerateCandidates } from "./candidates.js"
import { buildCandidateContexts } from "./context.js"
import { buildLines } from "./layout.js"
import { parseInvoicePdf, type PdfOptions } from "./pdf.js"

/** Deterministic extraction completes before any semantic model is invoked. */
export async function extractInvoiceEvidence(
  pdf: Uint8Array,
  options: PdfOptions = {},
): Promise<InvoiceEvidence> {
  const parsed = await parseInvoicePdf(pdf, options)
  const lines = buildLines(parsed.tokens)
  const candidates = enumerateCandidates(parsed.tokens, lines)
  const contexts = buildCandidateContexts(parsed.tokens, lines, candidates)
  return { version: 1, ...parsed, lines, candidates, contexts }
}
