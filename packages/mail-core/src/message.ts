import { bytesToBinary } from "./bytes"
import { normaliseEol } from "./canonicalize"

export interface RawHeader {
  readonly name: string
  readonly lowerName: string
  /** The field exactly as it sits on the wire, folding intact, without its terminating CRLF. */
  readonly raw: string
  /** Everything after the first colon, folding intact. */
  readonly value: string
  /** Position in the header block, top first. Repeated fields are selected from the bottom up. */
  readonly index: number
}

export interface ParsedMessage {
  readonly headers: readonly RawHeader[]
  /** Body octets as a latin-1 string with CRLF line endings. */
  readonly body: string
}

export function parseMessage(raw: Uint8Array): ParsedMessage {
  const text = normaliseEol(bytesToBinary(raw))
  const split = text.indexOf("\r\n\r\n")
  const headerBlock = split === -1 ? text : text.slice(0, split)
  const body = split === -1 ? "" : text.slice(split + 4)
  return { headers: parseHeaders(headerBlock), body }
}

function parseHeaders(block: string): RawHeader[] {
  const headers: RawHeader[] = []
  if (block === "") return headers

  const fields: string[] = []
  for (const line of block.split("\r\n")) {
    if (fields.length > 0 && /^[ \t]/.test(line)) fields[fields.length - 1] += "\r\n" + line
    else fields.push(line)
  }

  for (const field of fields) {
    const colon = field.indexOf(":")
    if (colon <= 0) continue // not a header field: mbox "From " lines, stray continuations
    const name = field.slice(0, colon)
    headers.push({
      name,
      lowerName: name.trim().toLowerCase(),
      raw: field,
      value: field.slice(colon + 1),
      index: headers.length,
    })
  }
  return headers
}

export function headersNamed(message: ParsedMessage, lowerName: string): RawHeader[] {
  return message.headers.filter((header) => header.lowerName === lowerName)
}
