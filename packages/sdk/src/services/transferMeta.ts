/**
 * The asserted token's `transfer` carries a 7-Field `meta` passthrough that lands unparsed in the
 * recipient's private `Transfer` event. The wallet fills it with one flat 217-byte TLV stream
 * (31 bytes per field, big-endian in each field's low 31 bytes; the top byte is always zero):
 *
 *   byte 0      format version (0x01)
 *   then        [type: u8][len: u8][value: len bytes] entries —
 *               0x01 memo (UTF-8, ≤ TRANSFER_MEMO_MAX_BYTES), 0x02 reference (the payment-request
 *               id as its 32-byte Fr value), 0x03 sender tag (ASCII, ≤ 32 bytes)
 *   then        0x00 terminator, zero fill
 *
 * Everything is sender-asserted (unconstrained delivery): the tag is display attribution the
 * recipient verifies against `Transfer.from` via the name registry. Decoding is total — any input
 * yields a (possibly empty) TransferMeta, never a throw — and unknown entry types are skipped by
 * `len`, so new fields can ship without breaking old readers.
 */

import { Fr } from "@aztec/aztec.js/fields"
import type { FieldLike } from "@aztec/aztec.js/abi"
import { MAX_TAG_LENGTH, TRANSFER_META_LEN } from "@obsidion/core/constants"

const BYTES_PER_FIELD = 31
const META_CAPACITY = TRANSFER_META_LEN * BYTES_PER_FIELD

const TLV_VERSION = 0x01
const TYPE_END = 0x00
const TYPE_MEMO = 0x01
const TYPE_REFERENCE = 0x02
const TYPE_SENDER_TAG = 0x03

const REFERENCE_LEN = Fr.SIZE_IN_BYTES
// Tags are ASCII (TAG_RE), so the claim-time character cap is also the byte cap.
const MAX_TAG_BYTES = MAX_TAG_LENGTH
const TAG_RE = /^[a-z0-9_-]+$/

/** Memo bytes guaranteed to fit even beside a maximum-length tag and a reference. */
export const TRANSFER_MEMO_MAX_BYTES =
  META_CAPACITY - 1 - (2 + REFERENCE_LEN) - (2 + MAX_TAG_BYTES) - 2 - 1

export interface TransferMeta {
  requestId?: string
  senderTag?: string
  memo?: string
}

export function buildTransferMeta(input: TransferMeta): Fr[] {
  const buf = Buffer.alloc(META_CAPACITY)
  buf[0] = TLV_VERSION
  let pos = 1
  const put = (type: number, value: Buffer) => {
    buf[pos] = type
    buf[pos + 1] = value.length
    value.copy(buf, pos + 2)
    pos += 2 + value.length
  }
  if (input.requestId) {
    const id = Fr.fromHexString(input.requestId)
    if (!id.isZero()) put(TYPE_REFERENCE, id.toBuffer())
  }
  if (input.senderTag) {
    const tag = Buffer.from(input.senderTag, "ascii")
    if (tag.length > MAX_TAG_BYTES) {
      throw new Error(`transfer meta tag exceeds ${MAX_TAG_BYTES} bytes`)
    }
    if (tag.length > 0) put(TYPE_SENDER_TAG, tag)
  }
  // The memo lane truncates instead of throwing: a display note must never fail the payment.
  if (input.memo) {
    const memo = Buffer.from(truncateUtf8(input.memo, TRANSFER_MEMO_MAX_BYTES), "utf8")
    if (memo.length > 0) put(TYPE_MEMO, memo)
  }
  return packMetaFields(buf, TRANSFER_META_LEN)
}

/**
 * Send-path variant: a display or join field never fails the payment. A non-field legacy request
 * id and an invalid tag (over 32 bytes, or failing the tag charset after lowercase/trim) are
 * dropped; everything else encodes strictly.
 */
export function buildTransferMetaForSend(input: TransferMeta): Fr[] {
  const out: TransferMeta = {}
  if (input.requestId) {
    try {
      Fr.fromHexString(input.requestId)
      out.requestId = input.requestId
    } catch {
      // legacy non-field id: the payment wins over the join
    }
  }
  if (input.senderTag) {
    const tag = input.senderTag.trim().toLowerCase()
    if (TAG_RE.test(tag) && tag.length <= MAX_TAG_BYTES) out.senderTag = tag
  }
  if (input.memo) out.memo = input.memo
  return buildTransferMeta(out)
}

/** Longest prefix of `value` that fits `maxBytes` UTF-8 bytes, cut at a codepoint boundary. */
export function truncateUtf8(value: string, maxBytes: number): string {
  const bytes = Buffer.from(value, "utf8")
  if (bytes.length <= maxBytes) return value
  let end = maxBytes
  // Walk back over continuation bytes (0b10xxxxxx) to the previous codepoint start.
  while (end > 0 && (bytes[end]! & 0xc0) === 0x80) end--
  return bytes.subarray(0, end).toString("utf8")
}

/**
 * Total decode: any input — wrong version, truncated arrays, overrunning lengths, duplicate
 * entries, invalid values — yields a (possibly empty) TransferMeta, never a throw. Duplicates are
 * first-wins so the result is a pure function of the stream prefix; a malformed entry (reference
 * len ≠ 32, zero reference, oversize or charset-invalid tag, zero-length or invalid-UTF-8 value)
 * is dropped, never repaired. Each iteration consumes ≥ 2 bytes, bounding the loop by the buffer.
 */
export function decodeTransferMeta(meta: readonly FieldLike[] | undefined): TransferMeta {
  const buf = unpackMetaFields(meta, TRANSFER_META_LEN)
  if (!buf || buf[0] !== TLV_VERSION) return {}

  const out: TransferMeta = {}
  let pos = 1
  while (pos + 1 < META_CAPACITY) {
    const type = buf[pos]!
    if (type === TYPE_END) break
    const len = buf[pos + 1]!
    const end = pos + 2 + len
    if (end > META_CAPACITY) break
    const value = buf.subarray(pos + 2, end)
    if (type === TYPE_REFERENCE && out.requestId === undefined && len === REFERENCE_LEN) {
      try {
        const id = Fr.fromBuffer(value)
        if (!id.isZero()) out.requestId = id.toString().toLowerCase()
      } catch {
        // ≥ field modulus: dropped
      }
    } else if (type === TYPE_SENDER_TAG && out.senderTag === undefined && len <= MAX_TAG_BYTES) {
      const tag = decodeText(value)
      if (tag && TAG_RE.test(tag)) out.senderTag = tag
    } else if (type === TYPE_MEMO && out.memo === undefined && len > 0) {
      const memo = decodeText(value)
      if (memo) out.memo = memo
    }
    pos = end
  }
  return out
}

/** `len` fields, each carrying 31 bytes of `buf` in its low bytes. Shared by every token `meta` passthrough. */
export function packMetaFields(buf: Buffer, len: number): Fr[] {
  const meta: Fr[] = []
  for (let i = 0; i < len; i++) {
    const chunk = buf.subarray(i * BYTES_PER_FIELD, (i + 1) * BYTES_PER_FIELD)
    meta.push(
      Fr.fromBuffer(Buffer.concat([Buffer.alloc(Fr.SIZE_IN_BYTES - BYTES_PER_FIELD), chunk])),
    )
  }
  return meta
}

/** Inverse of `packMetaFields`; undefined when `meta` is short or holds a non-field value. */
export function unpackMetaFields(
  meta: readonly FieldLike[] | undefined,
  len: number,
): Buffer | undefined {
  if (!meta || meta.length < len) return undefined
  try {
    return Buffer.concat(
      meta.slice(0, len).map((f) =>
        fieldLikeToFr(f)
          .toBuffer()
          .subarray(Fr.SIZE_IN_BYTES - BYTES_PER_FIELD),
      ),
    )
  } catch {
    return undefined
  }
}

const utf8Decoder = new TextDecoder("utf-8", { fatal: true })

function decodeText(bytes: Buffer): string | undefined {
  if (bytes.length === 0) return undefined
  try {
    return utf8Decoder.decode(bytes)
  } catch {
    return undefined
  }
}

export function fieldLikeToFr(v: FieldLike): Fr {
  if (v instanceof Fr) return v
  if (Buffer.isBuffer(v)) return Fr.fromBuffer(v)
  if (typeof v === "object") return v.toField()
  return new Fr(v)
}

/** Memo bytes that fit in the one field a paylink note escrows (version + memo header). */
export const PAYLINK_MEMO_MAX_BYTES = BYTES_PER_FIELD - 1 - 2

/**
 * The leading field of a memo-only meta stream, as escrowed in a paylink note. Truncates like the
 * send path: a memo never fails the deposit. Empty → zero.
 */
export function buildPaylinkMemo(memo: string | undefined): Fr {
  if (!memo) return Fr.ZERO
  return buildTransferMeta({ memo: truncateUtf8(memo, PAYLINK_MEMO_MAX_BYTES) })[0]!
}

/** Inverse of `buildPaylinkMemo`: pad the note's field back to a full stream and decode. */
export function decodePaylinkMemo(memo: FieldLike | undefined): string | undefined {
  if (memo === undefined) return undefined
  const padded: FieldLike[] = [memo]
  while (padded.length < TRANSFER_META_LEN) padded.push(Fr.ZERO)
  return decodeTransferMeta(padded).memo
}
