/**
 * Streaming transport grammar shared with invoice_leaf_lib::bound::mime.
 *
 * A boundary is held as three field limbs of 24 bytes, packed as it is read, and a delimiter
 * candidate is packed the same way, so matching is a limb comparison at the boundary's length.
 * The byte array a header keeps beside its limbs is for callers here; it is not circuit state.
 */
import { poseidon2Hash } from "@zkpassport/poseidon2"
import { toField } from "./field"

export const MIME_MAX_DEPTH = 3
export const MIME_MAX_PARTS = 16
export const MIME_BOUNDARY_BYTES = 70
export const MIME_HEADER_BYTES = 16384
export const MIME_HEADER_LINES = 64
export const MIME_STATE_TAG = 0x6d696d657634n
export const MIME_LIMB_BYTES = 24
export const MIME_LIMBS = 3
export const MIME_STATE_FIELDS = 54
/** Header bytes one generic chunk may hold; the planner cuts a chunk shorter rather than exceed it. */
export const MIME_HEADER_HINT = 128
export const MIME_BODY = 0
export const MIME_HEADERS = 1
export const MIME_DONE = 2

export interface MimeHeaderState {
  line: number
  blank: boolean
  line_len: number
  bytes: number
  count: number
  name: bigint
  name_len: number
  kind: number
  seen: number
  value_phase: number
  word: bigint
  word_len: number
  major: bigint
  major_len: number
  media: number
  encoding: number
  param_boundary: boolean
  has_boundary: boolean
  limbs: bigint[]
  boundary_len: number
  boundary_last: number
  /** The boundary's bytes, for callers; the circuit holds only the limbs. */
  boundary: number[]
}

export interface MimeState {
  mode: number
  depth: number
  parts: number
  pdf_count: number
  pdf_active: boolean
  limbs: bigint[][]
  boundary_lens: number[]
  children: number[]
  line_phase: number
  line_start: number
  line_pos: number
  line_limbs: bigint[]
  matches: number[]
  cr: boolean
  header: MimeHeaderState
}

/** Byte `c` appended at position `at` of a packed boundary. */
export function packMimeLimbs(limbs: readonly bigint[], at: number, c: number): bigint[] {
  const q = Math.floor(at / MIME_LIMB_BYTES)
  return limbs.map((limb, k) => (k === q ? limb * 256n + BigInt(c) : limb))
}
const zeroLimbs = (): bigint[] => [0n, 0n, 0n]
const sameLimbs = (a: readonly bigint[], b: readonly bigint[]) => a.every((limb, k) => limb === b[k])

const fail = (message: string): never => { throw new Error(`MIME ${message}`) }
const check = (condition: unknown, message: string): void => { if (!condition) fail(message) }
const lower = (c: number) => c >= 65 && c <= 90 ? c + 32 : c
const whitespace = (c: number) => c === 32 || c === 9
const token = (c: number) =>
  c >= 33 && c <= 126 && !'()<>@,;:\\"/[]?='.includes(String.fromCharCode(c))
const boundaryByte = (c: number) =>
  c >= 48 && c <= 57 || c >= 65 && c <= 90 || c >= 97 && c <= 122 ||
  "'()+_,-./:=? ".includes(String.fromCharCode(c))

export function mimeWord(text: string): bigint {
  return [...text].reduce((n, c) => n * 256n + BigInt(c.charCodeAt(0)), 0n)
}
const isWord = (word: bigint, len: number, expected: string) =>
  len === expected.length && word === mimeWord(expected)

export function emptyMimeHeader(): MimeHeaderState {
  return {
    line: 0, blank: false, line_len: 0, bytes: 0, count: 0,
    name: 0n, name_len: 0, kind: 0, seen: 0, value_phase: 0,
    word: 0n, word_len: 0, major: 0n, major_len: 0, media: 0, encoding: 0,
    param_boundary: false, has_boundary: false,
    limbs: zeroLimbs(), boundary_len: 0, boundary_last: 0,
    boundary: Array<number>(MIME_BOUNDARY_BYTES).fill(0),
  }
}

function appendWord(h: MimeHeaderState, byte: number): void {
  check(h.word_len < 31, "structural token exceeds 31 bytes")
  h.word = h.word * 256n + BigInt(lower(byte))
  h.word_len++
}
function resetWord(h: MimeHeaderState): void { h.word = 0n; h.word_len = 0 }
function finishMain(h: MimeHeaderState): void {
  check(h.word_len > 0, "header has an empty structural value")
  if (h.kind === 1) {
    check(h.major_len > 0, "Content-Type has no media subtype")
    check(!isWord(h.major, h.major_len, "message"), "message media types are unsupported")
    if (isWord(h.major, h.major_len, "multipart")) {
      if (isWord(h.word, h.word_len, "mixed")) h.media = 1
      else if (isWord(h.word, h.word_len, "alternative")) h.media = 2
      else fail("multipart type is unsupported")
    } else {
      h.media = isWord(h.major, h.major_len, "application") && isWord(h.word, h.word_len, "pdf") ? 3 : 0
    }
  } else if (h.kind === 2) {
    const encodings = ["7bit", "8bit", "binary", "base64", "quoted-printable"]
    const index = encodings.findIndex((value) => isWord(h.word, h.word_len, value))
    check(index >= 0, "transfer encoding is unsupported")
    h.encoding = index + 1
  }
  h.value_phase = 2
}
function beginParameterValue(h: MimeHeaderState): void {
  h.param_boundary = h.kind === 1 && isWord(h.word, h.word_len, "boundary")
  if (h.param_boundary) {
    check(!h.has_boundary, "Content-Type has duplicate boundary parameters")
  }
  h.value_phase = 6
}
function appendParameterByte(h: MimeHeaderState, c: number): void {
  if (!h.param_boundary) return
  check(boundaryByte(c), "boundary contains an unsupported byte")
  check(h.boundary_len < MIME_BOUNDARY_BYTES, "boundary exceeds 70 bytes")
  h.limbs = packMimeLimbs(h.limbs, h.boundary_len, c)
  h.boundary[h.boundary_len++] = c
  h.boundary_last = c
}
function finishParameter(h: MimeHeaderState): void {
  if (h.param_boundary) {
    check(h.boundary_len > 0, "boundary is empty")
    check(h.boundary_last !== 32, "boundary has trailing whitespace")
    h.has_boundary = true
  }
  h.value_phase = 10
}

function valueByte(h: MimeHeaderState, c: number): void {
  check(c === 9 || c >= 32 && c !== 127, "header contains a control byte")
  if (h.kind === 0) return
  const phase = h.value_phase
  if (phase === 0) {
    if (whitespace(c)) return
    check(token(c), "structural header value must start with a token")
    appendWord(h, c); h.value_phase = 1
  } else if (phase === 1) {
    if (token(c)) appendWord(h, c)
    else if (c === 47 && h.kind === 1) {
      check(h.word_len > 0 && h.major_len === 0, "Content-Type has an invalid slash")
      h.major = h.word; h.major_len = h.word_len; resetWord(h)
    } else {
      finishMain(h)
      check(whitespace(c) || c === 59 && h.kind !== 2, "invalid structural header delimiter")
      if (c === 59) h.value_phase = 3
    }
  } else if (phase === 2 || phase === 10) {
    if (whitespace(c)) return
    check(c === 59 && h.kind !== 2, "unexpected bytes after a structural header value")
    h.value_phase = 3
  } else if (phase === 3) {
    if (whitespace(c)) return
    check(token(c), "parameter name must be a token")
    resetWord(h); appendWord(h, c); h.value_phase = 4
  } else if (phase === 4) {
    if (token(c)) {
      check(!(c === 42 && h.kind === 1 && isWord(h.word, h.word_len, "boundary")), "extended boundary parameters are unsupported")
      appendWord(h, c)
    }
    else if (c === 61) beginParameterValue(h)
    else { check(whitespace(c), "invalid parameter name"); h.value_phase = 5 }
  } else if (phase === 5) {
    if (whitespace(c)) return
    check(c === 61, "parameter has no equals sign"); beginParameterValue(h)
  } else if (phase === 6) {
    if (whitespace(c)) return
    if (c === 34) h.value_phase = 8
    else { check(token(c), "parameter value must be quoted or a token"); appendParameterByte(h, c); h.value_phase = 7 }
  } else if (phase === 7) {
    if (token(c)) appendParameterByte(h, c)
    else {
      finishParameter(h)
      check(whitespace(c) || c === 59, "invalid parameter value delimiter")
      if (c === 59) h.value_phase = 3
    }
  } else if (phase === 8) {
    if (c === 34) finishParameter(h)
    else if (c === 92) h.value_phase = 9
    else appendParameterByte(h, c)
  } else if (phase === 9) {
    appendParameterByte(h, c); h.value_phase = 8
  } else fail("header parser has an invalid phase")
}

function finishHeader(h: MimeHeaderState): void {
  if (h.kind !== 0) {
    if (h.value_phase === 1) finishMain(h)
    if (h.value_phase === 7) finishParameter(h)
    check(h.value_phase === 2 || h.value_phase === 10, "structural header is incomplete")
  }
  h.name = 0n; h.name_len = 0; h.kind = 0; h.value_phase = 0
  h.word = 0n; h.word_len = 0; h.major = 0n; h.major_len = 0
  h.param_boundary = false; h.line = 0
}
function startHeader(h: MimeHeaderState, c: number): void {
  check(c >= 33 && c <= 126 && c !== 58, "header name is malformed")
  h.name = BigInt(lower(c)); h.name_len = 1; h.line = 1
}

/** Mutates one header-block state; returns true on its complete CRLF separator. */
export function mimeHeaderByte(h: MimeHeaderState, c: number): boolean {
  h.bytes++
  check(h.bytes <= MIME_HEADER_BYTES, "header block exceeds 16384 bytes")
  if (c !== 13 && c !== 10) {
    h.line_len++
    check(h.line_len <= 998, "header line exceeds 998 bytes")
  }
  if (h.line === 3) {
    check(c === 10, "header CR is not followed by LF")
    h.line_len = 0
    if (h.blank) { h.line = 0; return true }
    h.line = 4
  } else if (h.line === 0) {
    if (c === 13) { h.blank = true; h.line = 3 }
    else startHeader(h, c)
  } else if (h.line === 4) {
    if (whitespace(c)) { h.line = 2; valueByte(h, c) }
    else {
      finishHeader(h)
      if (c === 13) { h.blank = true; h.line = 3 }
      else startHeader(h, c)
    }
  } else if (h.line === 1) {
    if (c === 58) {
      h.kind = isWord(h.name, h.name_len, "content-type") ? 1
        : isWord(h.name, h.name_len, "content-transfer-encoding") ? 2
          : isWord(h.name, h.name_len, "content-disposition") ? 3 : 0
      if (h.kind) {
        const flag = 1 << h.kind - 1
        check(!(h.seen & flag), "duplicate structural header")
        h.seen |= flag
      }
      h.count++
      check(h.count <= MIME_HEADER_LINES, "header count exceeds 64")
      h.line = 2
    } else {
      check(c >= 33 && c <= 126, "header name is malformed")
      if (h.name_len < 31) h.name = h.name * 256n + BigInt(lower(c))
      h.name_len++
    }
  } else if (h.line === 2) {
    if (c === 13) { h.blank = false; h.line = 3 }
    else valueByte(h, c)
  } else fail("header parser has an invalid line state")
  return false
}

export function parseMimeHeaders(headers: string): MimeHeaderState {
  const state = emptyMimeHeader()
  const trimmed = headers.replace(/(?:\r\n)*$/, "")
  const block = trimmed ? trimmed + "\r\n\r\n" : "\r\n"
  let done = false
  for (let i = 0; i < block.length; i++) {
    check(!done, "outer headers contain a body separator")
    const byte = block.charCodeAt(i)
    check(byte <= 255, "outer headers are not raw bytes")
    done = mimeHeaderByte(state, byte)
  }
  check(done, "outer header block is incomplete")
  return state
}

/** The same structural field grammar also checks the DKIM-authenticated outer headers. */
export function parseRootMimeHeaders(headers: string): { boundary: number[]; boundary_len: number } {
  const state = parseMimeHeaders(headers)
  check(state.media === 1 || state.media === 2, "PDF proof requires a complete multipart MIME envelope")
  check(state.has_boundary && state.boundary_len > 0, "multipart root has no boundary")
  check(state.encoding <= 3, "multipart root transfer encoding is unsupported")
  return { boundary: state.boundary, boundary_len: state.boundary_len }
}

export interface MimePayloadSpan { start: number; end: number }
export interface MimeTraversal {
  boundary: number[]
  boundary_len: number
  start: number
  end: number
  initial: MimeState
  final: MimeState
}

export function initialMimeState(boundary: readonly number[], len: number): MimeState {
  check(Number.isInteger(len) && len > 0 && len <= MIME_BOUNDARY_BYTES, "root boundary has an unsupported length")
  check(boundary.length === MIME_BOUNDARY_BYTES, "root boundary has an incorrect padded width")
  check(boundary.every((c, i) => i < len ? boundaryByte(c) : c === 0), "root boundary or padding is invalid")
  check(boundary[len - 1] !== 32, "root boundary ends with whitespace")
  let limbs = zeroLimbs()
  for (let i = 0; i < len; i++) limbs = packMimeLimbs(limbs, i, boundary[i]!)
  return {
    mode: MIME_BODY, depth: 1, parts: 0, pdf_count: 0, pdf_active: false,
    limbs: [limbs, zeroLimbs(), zeroLimbs()],
    boundary_lens: [len, 0, 0], children: [0, 0, 0],
    line_phase: 0, line_start: 0, line_pos: 0, line_limbs: zeroLimbs(), matches: [0, 0, 0], cr: false,
    header: emptyMimeHeader(),
  }
}

/** Exactly invoice_leaf_lib::bound::mime::serialize. */
export function mimeStateFields(s: MimeState): bigint[] {
  const h = s.header
  return [
    MIME_STATE_TAG, s.mode, s.depth, s.parts, s.pdf_count, Number(s.pdf_active),
    ...[0, 1, 2].flatMap((d) => [...s.limbs[d]!, s.boundary_lens[d]!]),
    ...s.children, s.line_phase, s.line_start, s.line_pos, ...s.line_limbs, ...s.matches, Number(s.cr),
    h.line, Number(h.blank), h.line_len, h.bytes, h.count, h.name, h.name_len, h.kind,
    h.seen, h.value_phase, h.word, h.word_len, h.major, h.major_len, h.media, h.encoding,
    Number(h.param_boundary), Number(h.has_boundary), ...h.limbs, h.boundary_len, h.boundary_last,
  ].map(BigInt)
}
export const mimeStateCommit = (s: MimeState): string => toField(poseidon2Hash(mimeStateFields(s)))
/** The circuit's `MimeState`, field for field in its declaration order. */
export function mimeStateInputs(s: MimeState): Record<string, unknown> {
  const h = s.header
  const field = (v: bigint) => toField(v)
  return {
    mode: s.mode, depth: s.depth, parts: s.parts, pdf_count: s.pdf_count, pdf_active: s.pdf_active,
    limbs: s.limbs.map((limbs) => limbs.map(field)), boundary_lens: s.boundary_lens, children: s.children,
    line_phase: s.line_phase, line_start: s.line_start, line_pos: s.line_pos,
    line_limbs: s.line_limbs.map(field), matches: s.matches, cr: s.cr,
    header: {
      line: h.line, blank: h.blank, line_len: h.line_len, bytes: h.bytes, count: h.count,
      name: field(h.name), name_len: h.name_len, kind: h.kind, seen: h.seen, value_phase: h.value_phase,
      word: field(h.word), word_len: h.word_len, major: field(h.major), major_len: h.major_len,
      media: h.media, encoding: h.encoding, param_boundary: h.param_boundary, has_boundary: h.has_boundary,
      limbs: h.limbs.map(field), boundary_len: h.boundary_len, boundary_last: h.boundary_last,
    },
  }
}

function finishPart(s: MimeState, at: number, span: MimePayloadSpan): void {
  const h = s.header
  if (h.media === 1 || h.media === 2) {
    check(h.has_boundary, "multipart part has no boundary")
    check(h.encoding <= 3, "multipart part has a nonidentity transfer encoding")
    check(s.depth < MIME_MAX_DEPTH, "nesting exceeds depth three")
    s.limbs[s.depth] = [...h.limbs]
    s.boundary_lens[s.depth] = h.boundary_len
    s.children[s.depth] = 0
    s.depth++
  } else if (h.media === 3) {
    check(h.encoding === 4, "PDF part is not base64 encoded")
    check(s.pdf_count === 0, "message carries multiple PDF parts")
    if (span.start < 0) span.start = at
    check(at === span.start, "PDF headers do not end at the declared payload start")
    s.pdf_count = 1; s.pdf_active = true
  }
  s.header = emptyMimeHeader(); s.mode = MIME_BODY
  s.line_phase = 0; s.line_start = at; s.line_pos = 0; s.line_limbs = zeroLimbs(); s.matches = [0, 0, 0]; s.cr = false
}

function endLine(s: MimeState, next: number, span: MimePayloadSpan): void {
  let slot = -1
  let close = false
  if (s.line_phase === 2) {
    for (let i = 0; i < s.depth; i++) {
      const m = s.matches[i]!
      if (m === 2 || m === 4 || m === 5 || m === 6) {
        check(slot < 0, "boundary line is ambiguous")
        slot = i; close = m === 4 || m === 6
      }
    }
  }
  if (slot >= 0) {
    check(slot + 1 === s.depth, "parent boundary appears before child closes")
    if (s.pdf_active) {
      if (span.end < 0) span.end = s.line_start
      check(s.line_start === span.end, "PDF delimiter does not begin at the declared payload end")
      s.pdf_active = false
    }
    if (close) {
      check(s.children[slot] !== 0, "multipart has no body part")
      s.limbs[slot] = zeroLimbs()
      s.boundary_lens[slot] = 0; s.children[slot] = 0; s.depth--
      if (s.depth === 0) s.mode = MIME_DONE
    } else {
      check(s.parts < MIME_MAX_PARTS, "message exceeds sixteen parts")
      s.parts++; s.children[slot] = s.children[slot]! + 1
      s.mode = MIME_HEADERS; s.header = emptyMimeHeader()
    }
  }
  s.line_phase = 0; s.line_start = next; s.line_pos = 0; s.line_limbs = zeroLimbs(); s.cr = false
  s.matches = [0, 0, 0]
}

function bodyByte(s: MimeState, c: number, at: number, span: MimePayloadSpan): void {
  if (c === 10 && s.cr) { endLine(s, at + 1, span); return }
  if (s.cr) { s.line_phase = 3; s.matches = [0, 0, 0]; s.line_pos = 0; s.line_limbs = zeroLimbs() }
  s.cr = c === 13
  if (c === 13) return
  if (s.line_phase === 0) s.line_phase = c === 45 ? 1 : 3
  else if (s.line_phase === 1) {
    s.line_phase = c === 45 ? 2 : 3
    if (c === 45) s.matches = [0, 1, 2].map((i) => i < s.depth ? 1 : 0)
  } else if (s.line_phase === 2) {
    const inside = s.line_pos < MIME_BOUNDARY_BYTES
    const packed = inside ? packMimeLimbs(s.line_limbs, s.line_pos, c) : s.line_limbs
    let any = false
    for (let i = 0; i < MIME_MAX_DEPTH; i++) {
      const m = s.matches[i]!
      let next = 0
      if (m === 1) {
        // A candidate is decided at the boundary's own length, by the packed bytes.
        if (s.line_pos + 1 === s.boundary_lens[i]) next = sameLimbs(packed, s.limbs[i]!) ? 2 : 0
        else if (s.line_pos + 1 < s.boundary_lens[i]!) next = 1
      } else if (m === 2) next = c === 45 ? 3 : whitespace(c) ? 5 : 0
      else if (m === 3) next = c === 45 ? 4 : 0
      else if (m === 4) next = whitespace(c) ? 6 : 0
      else if (m === 5 || m === 6) next = whitespace(c) ? m : 0
      s.matches[i] = next; any ||= next !== 0
    }
    s.line_limbs = packed
    if (inside) s.line_pos++
    if (!any) { s.line_phase = 3; s.line_pos = 0; s.line_limbs = zeroLimbs() }
  }
}

/** Consume one byte without trusting a MIME-part offset supplied by the caller. */
export function mimeByte(s: MimeState, c: number, at: number, span: MimePayloadSpan): void {
  if (s.mode === MIME_HEADERS) {
    if (mimeHeaderByte(s.header, c)) finishPart(s, at + 1, span)
  } else if (s.mode === MIME_BODY) bodyByte(s, c, at, span)
  else check(s.mode === MIME_DONE, "parser mode is invalid")
}

export function advanceMime(
  state: MimeState, bytes: Uint8Array, start: number, span: MimePayloadSpan,
): MimeState {
  const out = structuredClone(state)
  for (let i = 0; i < bytes.length; i++) mimeByte(out, bytes[i]!, start + i, span)
  return out
}

/** Matching optimized continuation; canonical base64 validation remains the decoder's job. */
export function advancePdfMime(state: MimeState, bytes: Uint8Array, start: number): MimeState {
  const s = structuredClone(state)
  check(s.mode === MIME_BODY && s.pdf_active, "fast PDF leaf is outside an authenticated PDF part")
  check(s.line_phase === 0 || s.line_phase === 3, "fast PDF leaf begins inside a delimiter")
  check(s.matches.every((match) => match === 0), "fast PDF leaf carries boundary matches")
  for (let i = 0; i < bytes.length; i++) {
    const c = bytes[i]!
    check(c !== 45, "fast PDF leaf contains a delimiter byte")
    if (c === 10 && s.cr) { s.line_phase = 0; s.line_start = start + i + 1; s.cr = false }
    else {
      if (s.cr) s.line_phase = 3
      s.cr = c === 13
      if (c !== 13) s.line_phase = 3
    }
  }
  return s
}

/**
 * The chunk's header bytes in order, padded to the hint width: what `mime::parse_gathered` runs
 * its header machine over. A byte is a header byte when the parser is in HEADERS before reading it.
 */
export function gatherMimeHeaders(
  state: MimeState, bytes: Uint8Array, start: number, span: MimePayloadSpan,
): { headers: number[]; header_len: number } {
  const s = structuredClone(state)
  const headers: number[] = []
  for (let i = 0; i < bytes.length; i++) {
    if (s.mode === MIME_HEADERS) headers.push(bytes[i]!)
    mimeByte(s, bytes[i]!, start + i, span)
  }
  check(headers.length <= MIME_HEADER_HINT, "chunk holds more header bytes than the hint")
  const header_len = headers.length
  while (headers.length < MIME_HEADER_HINT) headers.push(0)
  return { headers, header_len }
}

/** One flag per body byte: whether the parser reads it as a header byte. */
export function mimeHeaderMask(initial: MimeState, body: Uint8Array, span: MimePayloadSpan): Uint8Array {
  const s = structuredClone(initial)
  const mask = new Uint8Array(body.length)
  for (let i = 0; i < body.length; i++) {
    if (s.mode === MIME_HEADERS) mask[i] = 1
    mimeByte(s, body[i]!, i, span)
  }
  return mask
}

export function assertMimeComplete(s: MimeState): void {
  check(s.mode === MIME_DONE && s.depth === 0, "body ends before every multipart closes")
  check(s.pdf_count === 1 && !s.pdf_active, "body does not contain exactly one complete PDF")
}

export function parseMimeBody(
  body: Uint8Array, boundary: readonly number[], boundaryLen: number, allowNoPdf = false,
): MimeTraversal {
  const initial = initialMimeState(boundary, boundaryLen)
  const span = { start: -1, end: -1 }
  const final = advanceMime(initial, body, 0, span)
  if (allowNoPdf && final.pdf_count === 0)
    check(final.mode === MIME_DONE && final.depth === 0, "body ends before every multipart closes")
  else assertMimeComplete(final)
  return { boundary: [...boundary], boundary_len: boundaryLen, ...span, initial, final }
}
