import type {
  CandidateContext,
  InvoiceCandidate,
  InvoiceLine,
  PdfToken,
} from "@obsidion/core/types"

const median = (values: number[]): number | null => {
  if (!values.length) return null
  const sorted = [...values].sort((a, b) => a - b)
  return sorted[Math.floor(sorted.length / 2)]
}
const round = (n: number) => Number(n.toFixed(6))

/** One deterministic, page-local context for every candidate; no model-driven windows. */
export function buildCandidateContexts(
  tokens: readonly PdfToken[],
  lines: readonly InvoiceLine[],
  candidates: readonly InvoiceCandidate[],
): CandidateContext[] {
  const tokenMap = new Map(tokens.map((t) => [t.id, t]))
  const lineMap = new Map(lines.map((line, i) => [line.id, i]))
  const pageMedians = new Map<number, number | null>()
  for (const page of new Set(tokens.map((t) => t.page)))
    pageMedians.set(
      page,
      median(
        tokens
          .filter((t) => t.page === page)
          .flatMap((t) => (t.fontSize === undefined ? [] : [t.fontSize])),
      ),
    )
  return candidates.map((c) => {
    const spans = c.spans ?? [c.span]
    const sourceLines = spans.map((span) => {
      const index = lineMap.get(span.lineId)
      if (index === undefined || lines[index].page !== c.page)
        throw new Error("Candidate has no source line on its page")
      return { index, line: lines[index], span }
    })
    const first = sourceLines[0]
    const last = sourceLines[sourceLines.length - 1]
    if (!first) throw new Error("Candidate has no source line")
    const selected = c.tokenIds.map((id) => {
      const token = tokenMap.get(id)
      if (!token) throw new Error("Candidate has no source token")
      return token
    })
    const fontSize = median(selected.flatMap((t) => (t.fontSize === undefined ? [] : [t.fontSize])))
    const pageMedian = pageMedians.get(c.page)
    const knownBold = selected.every((t) => t.bold !== undefined)
    const fields = {
      candidateId: c.id,
      type: c.type,
      value: c.rawValue,
      sameLine: sourceLines.map(({ line }) => line.text).join("\n"),
      left: first.line.text.slice(0, first.span.start).trim().slice(-256),
      right: last.line.text.slice(last.span.end).trim().slice(0, 256),
      above:
        lines[first.index - 1]?.page === c.page ? lines[first.index - 1].text.slice(0, 512) : "",
      below: lines[last.index + 1]?.page === c.page ? lines[last.index + 1].text.slice(0, 512) : "",
      page: c.page,
      bbox: { ...c.bbox },
      fontSize,
      fontRelative: fontSize !== null && pageMedian ? round(fontSize / pageMedian) : null,
      bold: knownBold ? selected.some((t) => t.bold) : null,
    }
    const text = [
      ["TYPE", fields.type],
      ["VALUE", fields.value],
      ["SAME_LINE", fields.sameLine],
      ["LEFT", fields.left],
      ["RIGHT", fields.right],
      ["ABOVE", fields.above],
      ["BELOW", fields.below],
      ["PAGE", fields.page],
      ["X", round(c.bbox.x)],
      ["Y", round(c.bbox.y)],
      ["WIDTH", round(c.bbox.width)],
      ["HEIGHT", round(c.bbox.height)],
      ["FONT_SIZE", fields.fontSize],
      ["FONT_RELATIVE", fields.fontRelative],
      ["BOLD", fields.bold],
    ]
      .map(([key, value]) => key + ": " + JSON.stringify(value))
      .join("\n")
    return { ...fields, text }
  })
}
