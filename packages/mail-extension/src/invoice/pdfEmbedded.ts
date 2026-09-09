/**
 * Pulls attachments out of a PDF/A-3 — the carrier ZUGFeRD and Factur-X use for their EN 16931 XML.
 *
 * Reaching that XML means reading the PDF's own object graph: the catalog's `/Names /EmbeddedFiles`
 * name tree maps each attachment name to a file specification, whose `/EF /F` entry is the stream
 * holding the bytes. That name tree is implemented here, over `pdfObjects.ts`, with no PDF library
 * — see that module for the limits (no cross-reference table, Flate-only streams, no decryption).
 *
 * Two fallbacks cover producers that stray: the catalog's `/AF` associated-files array, and failing
 * that a sweep for loose `/Type /Filespec` objects. Both are recorded as warnings, since a file
 * found that way was not reachable the way the specification says it should be.
 */

import { startsWithBytes } from "./bytes"
import {
  decodePdfStream,
  dictGet,
  expandObjectStreams,
  isDict,
  nameValue,
  parsePdfObjects,
  pdfStringToText,
  type PdfDocument,
  type PdfValue,
} from "./pdfObjects"

export interface PdfEmbeddedFile {
  name: string
  /** From the embedded stream's `/Subtype`, e.g. `text/xml`. */
  mediaType: string | null
  /** `/AFRelationship`; Factur-X marks its invoice XML `Alternative`. */
  relationship: string | null
  bytes: Uint8Array
}

export interface PdfEmbeddedFiles {
  files: PdfEmbeddedFile[]
  warnings: string[]
}

const MAX_TREE_DEPTH = 32

export async function readEmbeddedFiles(pdf: Uint8Array): Promise<PdfEmbeddedFiles> {
  const warnings: string[] = []
  if (!startsWithBytes(pdf, "%PDF")) warnings.push("missing %PDF header")

  const document = parsePdfObjects(pdf)
  await expandObjectStreams(document)

  const catalog = findCatalog(document)
  const specs: Array<{ key: string | null; value: PdfValue }> = []

  const tree = document.resolve(
    dictGet(document.resolve(dictGet(catalog, "Names")), "EmbeddedFiles"),
  )
  if (tree) collectNameTree(tree, document, specs, new Set(), 0)

  if (specs.length === 0) {
    const associated = document.resolve(dictGet(catalog, "AF"))
    if (associated?.kind === "array") {
      warnings.push("no EmbeddedFiles name tree; used the catalog /AF array")
      for (const item of associated.items) {
        const spec = document.resolve(item)
        if (spec) specs.push({ key: null, value: spec })
      }
    }
  }

  if (specs.length === 0) {
    for (const value of document.objects.values()) {
      if (nameValue(dictGet(value, "Type")) === "Filespec") specs.push({ key: null, value })
    }
    if (specs.length > 0)
      warnings.push("no EmbeddedFiles name tree; swept for loose /Filespec objects")
  }

  const files: PdfEmbeddedFile[] = []
  for (const spec of specs) {
    const file = await readFilespec(spec.value, spec.key, document, warnings)
    if (file) files.push(file)
  }
  return { files, warnings }
}

function findCatalog(document: PdfDocument): PdfValue | undefined {
  for (const value of document.objects.values()) {
    if (nameValue(dictGet(value, "Type")) === "Catalog") return value
  }
  return undefined
}

/** Name trees are `/Names` leaves of alternating key/value plus `/Kids` branches. */
function collectNameTree(
  node: PdfValue,
  document: PdfDocument,
  out: Array<{ key: string | null; value: PdfValue }>,
  visited: Set<PdfValue>,
  depth: number,
): void {
  if (depth > MAX_TREE_DEPTH || visited.has(node) || !isDict(node)) return
  visited.add(node)

  const names = document.resolve(dictGet(node, "Names"))
  if (names?.kind === "array") {
    for (let i = 0; i + 1 < names.items.length; i += 2) {
      const value = document.resolve(names.items[i + 1])
      if (value) out.push({ key: pdfStringToText(document.resolve(names.items[i])), value })
    }
  }

  const kids = document.resolve(dictGet(node, "Kids"))
  if (kids?.kind === "array") {
    for (const kid of kids.items) {
      const child = document.resolve(kid)
      if (child) collectNameTree(child, document, out, visited, depth + 1)
    }
  }
}

async function readFilespec(
  spec: PdfValue,
  key: string | null,
  document: PdfDocument,
  warnings: string[],
): Promise<PdfEmbeddedFile | null> {
  const embedded = document.resolve(dictGet(spec, "EF"))
  const stream = document.resolve(dictGet(embedded, "F") ?? dictGet(embedded, "UF"))
  const name =
    pdfStringToText(document.resolve(dictGet(spec, "UF"))) ??
    pdfStringToText(document.resolve(dictGet(spec, "F"))) ??
    key
  if (stream?.kind !== "stream") {
    warnings.push(`file specification without an embedded stream: ${name ?? "unnamed"}`)
    return null
  }

  const problems: string[] = []
  const bytes = await decodePdfStream(stream, document, problems)
  for (const problem of problems) warnings.push(`${name ?? "unnamed"}: ${problem}`)
  if (!bytes) return null

  return {
    name: name ?? "",
    mediaType: nameValue(document.resolve(dictGet(stream, "Subtype"))),
    relationship: nameValue(document.resolve(dictGet(spec, "AFRelationship"))),
    bytes,
  }
}
