import type { InvoiceEvidence, PdfToken } from "@obsidion/core/types"

export type PdfOptions = {
  /** A locally bundled PDF.js worker supplied by the browser composition root. Required in browsers. */
  worker?: Worker
  signal?: AbortSignal
  maxBytes?: number
  maxPages?: number
  maxTokens?: number
}

function positiveLimit(value: number | undefined, fallback: number): number {
  const limit = value ?? fallback
  if (!Number.isSafeInteger(limit) || limit <= 0)
    throw new Error("PDF limits must be positive safe integers")
  return limit
}

/** Blocks even incidental resource fetches; supported text needs no external font/CMap files. */
class LocalOnlyBinaryDataFactory {
  async fetch(): Promise<never> {
    throw new Error("External PDF resources are disabled")
  }
}

export async function documentHash(bytes: Uint8Array): Promise<string> {
  const hash = await globalThis.crypto.subtle.digest("SHA-256", new Uint8Array(bytes))
  return Array.from(new Uint8Array(hash), (b) => b.toString(16).padStart(2, "0")).join("")
}

/** No URL input, rendering, OCR, scripting, or remote resource lookup. */
export async function parseInvoicePdf(input: Uint8Array, options: PdfOptions = {}) {
  options.signal?.throwIfAborted()
  const maxBytes = positiveLimit(options.maxBytes, 20 * 1024 * 1024)
  const maxPages = positiveLimit(options.maxPages, 64)
  const maxTokens = positiveLimit(options.maxTokens, 100_000)
  if (input.byteLength > maxBytes) throw new Error("PDF byte limit exceeded")
  if (typeof window !== "undefined" && !options.worker)
    throw new Error("A locally bundled PDF.js worker is required in browsers")
  const bytes = new Uint8Array(input)
  if (!new TextDecoder().decode(bytes.subarray(0, 1024)).includes("%PDF-"))
    throw new Error("Not a PDF")
  const documentSha256 = await documentHash(bytes)
  options.signal?.throwIfAborted()
  const pdfjs = await import("pdfjs-dist/legacy/build/pdf.mjs")
  const worker = options.worker ? pdfjs.PDFWorker.create({ port: options.worker }) : undefined
  const loading = pdfjs.getDocument({
    data: bytes,
    worker,
    isEvalSupported: false,
    useSystemFonts: false,
    disableFontFace: true,
    useWorkerFetch: false,
    stopAtErrors: true,
    BinaryDataFactory: LocalOnlyBinaryDataFactory,
    enableXfa: false,
    useWasm: false,
    disableRange: true,
    disableStream: true,
    disableAutoFetch: true,
    isOffscreenCanvasSupported: false,
    isImageDecoderSupported: false,
    verbosity: 0,
  })
  const abort = () => {
    void loading.destroy().catch(() => undefined)
  }
  options.signal?.addEventListener("abort", abort, { once: true })
  const tokens: PdfToken[] = []
  const pages: InvoiceEvidence["pages"] = []
  const issues: string[] = []
  try {
    options.signal?.throwIfAborted()
    const pdf = await loading.promise
    if (pdf.numPages > maxPages) throw new Error("PDF page limit exceeded")
    for (let pageNumber = 1; pageNumber <= pdf.numPages; pageNumber++) {
      options.signal?.throwIfAborted()
      const page = await pdf.getPage(pageNumber)
      const viewport = page.getViewport({ scale: 1 })
      if (![viewport.width, viewport.height].every((n) => Number.isFinite(n) && n > 0))
        throw new Error("Invalid page dimensions")
      if (viewport.rotation !== 0) issues.push(`Page ${pageNumber}: rotated pages are unsupported`)
      pages.push({
        page: pageNumber,
        width: viewport.width,
        height: viewport.height,
        rotation: viewport.rotation,
      })
      const content = await page.getTextContent({ disableNormalization: true })
      options.signal?.throwIfAborted()
      const before = tokens.length
      content.items.forEach((item, itemIndex) => {
        if (!("str" in item) || !item.str.trim()) return
        const style = content.styles[item.fontName]
        const transform = pdfjs.Util.transform(viewport.transform, item.transform)
        const size = Math.hypot(transform[2], transform[3])
        const angle = Math.atan2(transform[1], transform[0])
        if (
          ![...transform, item.width, size].every(Number.isFinite) ||
          size <= 0 ||
          item.width < 0
        ) {
          issues.push(`Page ${pageNumber}: invalid text geometry`)
          return
        }
        if (style?.vertical || item.dir === "rtl" || Math.abs(angle) > 0.01)
          issues.push(`Page ${pageNumber}: unsupported text orientation or geometry`)
        const ascent = (style?.ascent ?? 0.8) * size
        for (const word of item.str.matchAll(/\S+/gu)) {
          const start = word.index
          const end = start + word[0].length
          // Character boxes approximate widths; exact source spans are retained separately.
          const left = transform[4] + (item.width * start) / item.str.length
          const width = (item.width * (end - start)) / item.str.length
          tokens.push({
            id: tokens.length,
            page: pageNumber,
            text: word[0],
            x: left / viewport.width,
            y: (transform[5] - ascent) / viewport.height,
            width: width / viewport.width,
            height: (size || 1) / viewport.height,
            fontSize: size,
            ...(/bold|black|heavy/i.test(style?.fontFamily ?? "") ? { bold: true } : {}),
            source: {
              documentSha256,
              pageRef: page.ref,
              itemIndex,
              charStart: start,
              charEnd: end,
              // PDF.js prefixes names with a process-global document counter. Keep only the
              // document-local part so repeated parses produce the same provenance.
              fontName: item.fontName.replace(/^g_d\d+_/, ""),
              transform: [...item.transform],
            },
          })
          if (tokens.length > maxTokens) throw new Error("PDF token limit exceeded")
        }
      })
      if (tokens.length === before)
        issues.push(`Page ${pageNumber}: no extractable text; OCR is unsupported`)
      if (
        tokens
          .slice(before)
          .some((t) => /[\u0000-\u0008\u000b\u000c\u000e-\u001f\ufffd]/u.test(t.text))
      )
        issues.push(`Page ${pageNumber}: unmapped text`)
      page.cleanup()
    }
    options.signal?.throwIfAborted()
    return {
      documentSha256,
      byteLength: input.byteLength,
      parser: `pdfjs-dist@${pdfjs.version}`,
      pages,
      tokens,
      issues: [...new Set(issues)],
    }
  } catch (error) {
    options.signal?.throwIfAborted()
    throw error
  } finally {
    options.signal?.removeEventListener("abort", abort)
    await loading.destroy()
    await worker?.destroy()
  }
}
