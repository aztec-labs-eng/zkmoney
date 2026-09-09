/**
 * A small tolerant XML reader for e-invoicing payloads.
 *
 * Hand-rolled rather than DOMParser so the module runs in a worker or a test runner without a DOM,
 * and rather than a library so the extension stays dependency-free. It resolves namespaces but
 * indexes nodes by local name: EN 16931 documents agree on element names and namespace URIs, while
 * prefixes vary by producer.
 */

import { bytesToBinary, decodeText } from "./bytes"

export interface XmlNode {
  /** Local name, prefix stripped. */
  name: string
  /** Resolved namespace URI, or `""` when none is in scope. */
  namespace: string
  /** Raw attribute names, namespace declarations included. */
  attrs: Record<string, string>
  children: XmlNode[]
  /** Direct text content only, entities resolved. */
  text: string
}

export function parseXml(input: string | Uint8Array): XmlNode | null {
  const text = typeof input === "string" ? input : decodeXmlBytes(input)
  return parseDocument(text.charCodeAt(0) === 0xfeff ? text.slice(1) : text)
}

export function child(node: XmlNode | undefined, name: string): XmlNode | undefined {
  return node?.children.find((candidate) => candidate.name === name)
}

/** Walks down consecutive local names, e.g. `path(root, "ExchangedDocument", "ID")`. */
export function path(node: XmlNode | undefined, ...names: string[]): XmlNode | undefined {
  let current = node
  for (const name of names) {
    current = child(current, name)
    if (!current) return undefined
  }
  return current
}

export function pathText(node: XmlNode | undefined, ...names: string[]): string | null {
  return nodeText(path(node, ...names))
}

/** Depth-first search by local name, for fields whose depth varies across profiles. */
export function findFirst(node: XmlNode | undefined, name: string): XmlNode | undefined {
  if (!node) return undefined
  for (const candidate of node.children) {
    if (candidate.name === name) return candidate
    const nested = findFirst(candidate, name)
    if (nested) return nested
  }
  return undefined
}

export function nodeText(node: XmlNode | undefined): string | null {
  const text = node?.text.trim()
  return text ? text : null
}

/** Honours a byte-order mark or an XML declaration's encoding; UTF-8 otherwise. */
export function decodeXmlBytes(bytes: Uint8Array): string {
  if (bytes[0] === 0xff && bytes[1] === 0xfe) return decodeText(bytes, "utf-16le")
  if (bytes[0] === 0xfe && bytes[1] === 0xff) return decodeText(bytes, "utf-16be")
  const head = bytesToBinary(bytes.subarray(0, 200))
  const declared = /<\?xml[^>]*\bencoding\s*=\s*["']([^"']+)["']/i.exec(head)
  return decodeText(bytes, declared?.[1] ?? "utf-8")
}

interface OpenElement {
  node: XmlNode
  scope: Record<string, string>
}

function parseDocument(text: string): XmlNode | null {
  const stack: OpenElement[] = []
  let root: XmlNode | null = null
  let cursor = 0

  while (cursor < text.length) {
    const open = text.indexOf("<", cursor)
    if (open < 0) break
    if (open > cursor) appendText(stack, decodeXmlEntities(text.slice(cursor, open)))

    if (text.startsWith("<!--", open)) {
      cursor = skipPast(text, open, "-->")
      continue
    }
    if (text.startsWith("<![CDATA[", open)) {
      const end = text.indexOf("]]>", open)
      const stop = end < 0 ? text.length : end
      appendText(stack, text.slice(open + 9, stop))
      cursor = end < 0 ? text.length : end + 3
      continue
    }
    if (text.startsWith("<?", open)) {
      cursor = skipPast(text, open, "?>")
      continue
    }
    if (text.startsWith("<!", open)) {
      cursor = skipDeclaration(text, open)
      continue
    }
    if (text.startsWith("</", open)) {
      const end = text.indexOf(">", open)
      const stop = end < 0 ? text.length : end
      closeElement(stack, localName(text.slice(open + 2, stop).trim()))
      cursor = end < 0 ? text.length : end + 1
      continue
    }

    const tag = readTag(text, open)
    if (!tag) break
    const element = openElement(stack, tag.name, tag.attrs)
    if (!root) root = element.node
    if (!tag.selfClosing) stack.push(element)
    cursor = tag.end
  }

  return root
}

function appendText(stack: OpenElement[], text: string): void {
  const top = stack[stack.length - 1]
  if (top) top.node.text += text
}

function openElement(
  stack: OpenElement[],
  qualified: string,
  attrs: Record<string, string>,
): OpenElement {
  const parent = stack[stack.length - 1]
  const scope = { ...(parent?.scope ?? {}) }
  for (const [key, value] of Object.entries(attrs)) {
    if (key === "xmlns") scope[""] = value
    else if (key.startsWith("xmlns:")) scope[key.slice(6)] = value
  }
  const colon = qualified.indexOf(":")
  const prefix = colon < 0 ? "" : qualified.slice(0, colon)
  const node: XmlNode = {
    name: colon < 0 ? qualified : qualified.slice(colon + 1),
    namespace: scope[prefix] ?? "",
    attrs,
    children: [],
    text: "",
  }
  if (parent) parent.node.children.push(node)
  return { node, scope }
}

/** Tolerates a stray or mismatched end tag by unwinding to the nearest matching open element. */
function closeElement(stack: OpenElement[], name: string): void {
  for (let depth = stack.length - 1; depth >= 0; depth--) {
    if (stack[depth]?.node.name === name) {
      stack.length = depth
      return
    }
  }
}

interface Tag {
  name: string
  attrs: Record<string, string>
  selfClosing: boolean
  end: number
}

function readTag(text: string, open: number): Tag | null {
  let cursor = open + 1
  const nameEnd = findTagNameEnd(text, cursor)
  const name = text.slice(cursor, nameEnd)
  if (!name) return null
  cursor = nameEnd

  const attrs: Record<string, string> = {}
  let selfClosing = false
  while (cursor < text.length) {
    while (cursor < text.length && /\s/.test(text[cursor] as string)) cursor++
    if (text[cursor] === "/") {
      selfClosing = true
      cursor++
      continue
    }
    if (text[cursor] === ">") {
      cursor++
      break
    }
    const attrStart = cursor
    while (cursor < text.length && !/[\s=>/]/.test(text[cursor] as string)) cursor++
    const attrName = text.slice(attrStart, cursor)
    if (!attrName) {
      cursor++
      continue
    }
    while (cursor < text.length && /\s/.test(text[cursor] as string)) cursor++
    if (text[cursor] !== "=") {
      attrs[attrName] = ""
      continue
    }
    cursor++
    while (cursor < text.length && /\s/.test(text[cursor] as string)) cursor++
    const value = readAttributeValue(text, cursor)
    attrs[attrName] = decodeXmlEntities(value.text)
    cursor = value.end
  }
  return { name, attrs, selfClosing, end: cursor }
}

function findTagNameEnd(text: string, from: number): number {
  let cursor = from
  while (cursor < text.length && !/[\s>/]/.test(text[cursor] as string)) cursor++
  return cursor
}

function readAttributeValue(text: string, from: number): { text: string; end: number } {
  const quote = text[from]
  if (quote === '"' || quote === "'") {
    const end = text.indexOf(quote, from + 1)
    const stop = end < 0 ? text.length : end
    return { text: text.slice(from + 1, stop), end: stop + 1 }
  }
  let cursor = from
  while (cursor < text.length && !/[\s>]/.test(text[cursor] as string)) cursor++
  return { text: text.slice(from, cursor), end: cursor }
}

function skipPast(text: string, from: number, terminator: string): number {
  const end = text.indexOf(terminator, from)
  return end < 0 ? text.length : end + terminator.length
}

/** `<!DOCTYPE ...>`, including an internal subset in square brackets. */
function skipDeclaration(text: string, from: number): number {
  let depth = 0
  for (let cursor = from; cursor < text.length; cursor++) {
    const char = text[cursor]
    if (char === "[") depth++
    else if (char === "]") depth--
    else if (char === ">" && depth <= 0) return cursor + 1
  }
  return text.length
}

const NAMED_ENTITIES: Record<string, string> = {
  amp: "&",
  lt: "<",
  gt: ">",
  quot: '"',
  apos: "'",
}

export function decodeXmlEntities(text: string): string {
  if (!text.includes("&")) return text
  return text.replace(/&(#x?[0-9a-f]+|[a-z]+);/gi, (whole, body: string) => {
    if (body.startsWith("#x") || body.startsWith("#X")) {
      return codePoint(parseInt(body.slice(2), 16)) ?? whole
    }
    if (body.startsWith("#")) return codePoint(parseInt(body.slice(1), 10)) ?? whole
    return NAMED_ENTITIES[body.toLowerCase()] ?? whole
  })
}

function codePoint(value: number): string | null {
  return Number.isFinite(value) && value >= 0 && value <= 0x10ffff
    ? String.fromCodePoint(value)
    : null
}

function localName(qualified: string): string {
  const colon = qualified.indexOf(":")
  return colon < 0 ? qualified : qualified.slice(colon + 1)
}
