import { Reader, concat, varint } from "./bytes.js"
import { OhttpError } from "./errors.js"

/** A field line: a lowercase name and its value. */
export type Field = readonly [name: string, value: string]

export interface BhttpRequest {
  readonly method: string
  readonly scheme: string
  readonly authority: string
  readonly path: string
  readonly headers: readonly Field[]
  readonly content: Uint8Array
  readonly trailers: readonly Field[]
}

export interface BhttpResponse {
  readonly status: number
  readonly headers: readonly Field[]
  readonly content: Uint8Array
  readonly trailers: readonly Field[]
}

/**
 * Padding sizes in bytes: a message is zero-padded to the smallest that fits, else to the next
 * multiple of the largest. Powers of four cap the overhead at 4x.
 */
export const DEFAULT_PADDING_BUCKETS: readonly number[] = Object.freeze([
  1024, 4096, 16384, 65536, 262144, 1048576, 4194304,
])

const REQUEST_FRAMING = 0
const RESPONSE_FRAMING = 1

// RFC 9110 token characters, lowercase only (RFC 9113 §8.2.1).
const FIELD_NAME = /^[!#$%&'*+\-.^_`|~0-9a-z]+$/
// RFC 9110 §5.5 field-value: visible ASCII, obs-text, and inner SP or HTAB; no other CTL.
const FIELD_VALUE = /^(?:[\x21-\x7e\x80-\xff](?:[\t\x20-\x7e\x80-\xff]*[\x21-\x7e\x80-\xff])?)?$/
// RFC 9110 §9.1: a method is a token.
const METHOD = /^[!#$%&'*+\-.^_`|~0-9A-Za-z]+$/
// RFC 3986 §3.2 host and optional port, no userinfo. The authority is the request's only host.
const AUTHORITY = /^(?:[A-Za-z0-9\-._~%!$&'()*+,;=]+|\[[0-9A-Fa-f:.]+\])(?::[0-9]{1,5})?$/
// One leading "/" and no "#" or "\", so no URL parser reads another host from it.
const PATH = /^\/(?![/\\])[\x21\x22\x24-\x5b\x5d-\x7e]*$/

/** Each char is one byte (latin-1), as in fetch's ByteString. */
function encodeString(text: string): Uint8Array {
  const out = new Uint8Array(text.length)
  for (let i = 0; i < text.length; i++) {
    const c = text.charCodeAt(i)
    if (c > 0xff) throw new OhttpError("bhttp.malformed", "non-latin-1 character")
    out[i] = c
  }
  return out
}

function decodeString(bytes: Uint8Array): string {
  let out = ""
  for (const b of bytes) out += String.fromCharCode(b)
  return out
}

const prefixed = (bytes: Uint8Array) => concat(varint(bytes.length), bytes)

function checkField([name, value]: Field): void {
  if (!FIELD_NAME.test(name)) throw new OhttpError("bhttp.malformed", "field name")
  if (!FIELD_VALUE.test(value)) throw new OhttpError("bhttp.malformed", "field value")
}

/** RFC 9292 §3.4 control data, under the RFC 9113 §8.3.1 rules for http and https. */
function checkControl({ method, scheme, authority, path }: BhttpRequest): void {
  if (!METHOD.test(method)) throw new OhttpError("bhttp.malformed", "method")
  if (scheme !== "https" && scheme !== "http") throw new OhttpError("bhttp.malformed", "scheme")
  if (!AUTHORITY.test(authority)) throw new OhttpError("bhttp.malformed", "authority")
  if (!PATH.test(path) && !(path === "*" && method === "OPTIONS")) {
    throw new OhttpError("bhttp.malformed", "path")
  }
}

// RFC 9113 §8.2.2 connection-specific fields; `te` is allowed only as "trailers".
const CONNECTION_FIELDS = new Set([
  "connection",
  "keep-alive",
  "proxy-connection",
  "transfer-encoding",
  "upgrade",
])

/** Refuses `host`, connection-specific fields, a wrong `content-length` and 100-continue. */
function checkRequestFields({ headers, trailers, content }: BhttpRequest): void {
  for (const [name, value] of [...headers, ...trailers]) {
    const lower = value.toLowerCase()
    if (
      name === "host" ||
      CONNECTION_FIELDS.has(name) ||
      (name === "te" && lower !== "trailers") ||
      (name === "content-length" && value !== String(content.length)) ||
      (name === "expect" && lower.split(",").some((t) => t.trim() === "100-continue"))
    ) {
      throw new OhttpError("bhttp.malformed", `${name} field`)
    }
  }
}

/**
 * Fields in one section. Each decoded field costs far more memory than its bytes, so a section of
 * tiny fields must not be bounded by size alone.
 */
const MAX_FIELDS = 256

function encodeFields(fields: readonly Field[]): Uint8Array {
  if (fields.length > MAX_FIELDS) throw new OhttpError("bhttp.malformed", "too many fields")
  return prefixed(
    concat(
      ...fields.map((field) => {
        checkField(field)
        return concat(prefixed(encodeString(field[0])), prefixed(encodeString(field[1])))
      }),
    ),
  )
}

function readFields(r: Reader): Field[] {
  const section = new Reader(r.prefixed(), "bhttp.malformed")
  const fields: Field[] = []
  while (section.remaining > 0) {
    if (fields.length === MAX_FIELDS) throw new OhttpError("bhttp.malformed", "too many fields")
    const field: Field = [decodeString(section.prefixed()), decodeString(section.prefixed())]
    checkField(field)
    fields.push(field)
  }
  return fields
}

/** Trailing empty parts are truncated, but never the header section (RFC 9292 §3.8). */
function encodeBody(m: BhttpRequest | BhttpResponse): Uint8Array {
  const parts = [encodeFields(m.headers), prefixed(m.content), encodeFields(m.trailers)]
  while (parts.length > 1 && parts[parts.length - 1]!.length === 1) parts.pop()
  return concat(...parts)
}

/** A truncated part reads as empty. What follows the trailers must be zero padding. */
function readBody(r: Reader): Pick<BhttpResponse, "headers" | "content" | "trailers"> {
  const headers = r.remaining === 0 ? [] : readFields(r)
  const content = r.remaining === 0 ? new Uint8Array(0) : r.prefixed().slice()
  const trailers = r.remaining === 0 ? [] : readFields(r)
  if (r.rest().some((b) => b !== 0)) throw new OhttpError("bhttp.malformed", "non-zero padding")
  return { headers, content, trailers }
}

/** The size a message of `length` bytes pads to under `buckets`. */
export function paddedLength(
  length: number,
  buckets: readonly number[] = DEFAULT_PADDING_BUCKETS,
): number {
  const largest = buckets[buckets.length - 1]
  if (largest === undefined) return length
  return buckets.find((b) => b >= length) ?? Math.ceil(length / largest) * largest
}

function pad(message: Uint8Array, buckets: readonly number[]): Uint8Array {
  if (
    buckets.some((b, i) => !Number.isSafeInteger(b) || b <= 0 || (i > 0 && b <= buckets[i - 1]!))
  ) {
    throw new OhttpError("bhttp.invalidPadding", "buckets must be ascending positive integers")
  }
  if (buckets.length === 0) return message
  const out = new Uint8Array(paddedLength(message.length, buckets))
  out.set(message)
  return out
}

/** Encodes a known-length request, zero-padded to `buckets`; `[]` turns padding off. */
export function encodeRequest(
  request: BhttpRequest,
  buckets: readonly number[] = DEFAULT_PADDING_BUCKETS,
): Uint8Array {
  checkControl(request)
  checkRequestFields(request)
  const control = [request.method, request.scheme, request.authority, request.path]
  const message = concat(
    varint(REQUEST_FRAMING),
    ...control.map((part) => prefixed(encodeString(part))),
    encodeBody(request),
  )
  return pad(message, buckets)
}

/** Encodes a known-length response, zero-padded to `buckets`; `[]` turns padding off. */
export function encodeResponse(
  response: BhttpResponse,
  buckets: readonly number[] = DEFAULT_PADDING_BUCKETS,
): Uint8Array {
  if (!Number.isInteger(response.status) || response.status < 200 || response.status > 599) {
    throw new OhttpError("bhttp.malformed", "final status must be 200..599")
  }
  return pad(
    concat(varint(RESPONSE_FRAMING), varint(response.status), encodeBody(response)),
    buckets,
  )
}

/** Decodes a known-length request. */
export function decodeRequest(bytes: Uint8Array): BhttpRequest {
  const r = new Reader(bytes, "bhttp.malformed")
  if (r.varint() !== REQUEST_FRAMING) throw new OhttpError("bhttp.malformed", "framing indicator")
  const method = decodeString(r.prefixed())
  const scheme = decodeString(r.prefixed())
  const authority = decodeString(r.prefixed())
  const path = decodeString(r.prefixed())
  const request = { method, scheme, authority, path, ...readBody(r) }
  checkControl(request)
  checkRequestFields(request)
  return request
}

/** Decodes a known-length response, dropping informational (1xx) responses. */
export function decodeResponse(bytes: Uint8Array): BhttpResponse {
  const r = new Reader(bytes, "bhttp.malformed")
  if (r.varint() !== RESPONSE_FRAMING) throw new OhttpError("bhttp.malformed", "framing indicator")
  let status = r.varint()
  while (status >= 100 && status <= 199) {
    readFields(r)
    status = r.varint()
  }
  if (status < 200 || status > 599) throw new OhttpError("bhttp.malformed", "status")
  return { status, ...readBody(r) }
}
