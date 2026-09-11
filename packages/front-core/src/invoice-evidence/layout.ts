import type { BoundingBox, InvoiceLine, PdfToken } from "@obsidion/core/types"

export function unionBoxes(boxes: readonly BoundingBox[]): BoundingBox {
  if (!boxes.length) throw new Error("Cannot union an empty set of boxes")
  const x = Math.min(...boxes.map((b) => b.x))
  const y = Math.min(...boxes.map((b) => b.y))
  return {
    x,
    y,
    width: Math.max(...boxes.map((b) => b.x + b.width)) - x,
    height: Math.max(...boxes.map((b) => b.y + b.height)) - y,
  }
}

/** Geometric order, independent of paint order. Ties retain source-token order. */
export function buildLines(tokens: readonly PdfToken[]): InvoiceLine[] {
  const centerY = (token: PdfToken) => token.y + token.height / 2
  const sorted = [...tokens].sort(
    (a, b) => a.page - b.page || centerY(a) - centerY(b) || a.x - b.x || a.id - b.id,
  )
  const groups: PdfToken[][] = []
  const seen = new Set<number>()
  for (const token of sorted) {
    if (
      ![token.x, token.y, token.width, token.height].every(Number.isFinite) ||
      token.width < 0 ||
      token.height <= 0
    )
      throw new Error("Invalid token geometry")
    if (
      !Number.isSafeInteger(token.id) ||
      seen.has(token.id) ||
      !Number.isSafeInteger(token.page) ||
      token.page < 1
    )
      throw new Error("Invalid or duplicate token identity")
    seen.add(token.id)
    const center = centerY(token)
    let group: PdfToken[] | undefined
    // Centers are monotonic: once outside this token's vertical tolerance no earlier
    // row can match. Avoid scanning every previous page for each token.
    for (let i = groups.length - 1; i >= 0; i--) {
      const anchor = groups[i][0]
      const distance = center - centerY(anchor)
      if (anchor.page !== token.page || distance > token.height * 0.45) break
      if (distance <= Math.min(anchor.height, token.height) * 0.45) {
        group = groups[i]
        break
      }
    }
    if (group) group.push(token)
    else groups.push([token])
  }
  groups.sort(
    (a, b) =>
      a[0].page - b[0].page ||
      Math.min(...a.map((t) => t.y)) - Math.min(...b.map((t) => t.y)) ||
      a[0].x - b[0].x ||
      a[0].id - b[0].id,
  )
  return groups.map((group, id) => {
    group.sort((a, b) => a.x - b.x || a.id - b.id)
    let text = ""
    const spans: InvoiceLine["tokens"] = []
    group.forEach((token, i) => {
      const previous = group[i - 1]
      const sourceWhitespace =
        previous &&
        token.source.itemIndex === previous.source.itemIndex &&
        token.source.charStart > previous.source.charEnd
      const geometricGap =
        previous &&
        token.x - previous.x - previous.width > Math.min(previous.height, token.height) * 0.12
      if (sourceWhitespace || geometricGap) text += " "
      spans.push({ tokenId: token.id, start: text.length, end: text.length + token.text.length })
      text += token.text
    })
    return { id, page: group[0].page, text, bbox: unionBoxes(group), tokens: spans }
  })
}
