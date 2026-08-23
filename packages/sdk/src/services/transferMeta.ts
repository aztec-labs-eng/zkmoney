/**
 * The asserted token's `transfer` carries a 7-Field `meta` passthrough that lands unparsed in the
 * recipient's private `Transfer` event. The wallet lays it out as:
 *   [0]    payment-request id (a BN254 field), so a fulfilling payment links back to its request;
 *   [1..2] sender's bare tag, ASCII, 31 bytes per Field;
 *   [3..6] memo, UTF-8, 31 bytes per Field (124 max).
 * Zero slots mean "absent". Everything is sender-asserted (unconstrained delivery): the tag is
 * display attribution the recipient verifies against `Transfer.from` via the name registry.
 */

import { Fr } from "@aztec/aztec.js/fields"
import type { FieldLike } from "@aztec/aztec.js/abi"
import { TRANSFER_META_LEN } from "@obsidion/core/constants"

const BYTES_PER_FIELD = 31
const TAG_SLOTS = [1, 2] as const
const MEMO_SLOTS = [3, 4, 5, 6] as const

export const TRANSFER_MEMO_MAX_BYTES = MEMO_SLOTS.length * BYTES_PER_FIELD

export interface TransferMeta {
  requestId?: string
  senderTag?: string
  memo?: string
}

export function buildTransferMeta(input: TransferMeta): Fr[] {
  const meta: Fr[] = new Array<Fr>(TRANSFER_META_LEN).fill(Fr.ZERO)
  if (input.requestId) meta[0] = Fr.fromHexString(input.requestId)
  if (input.senderTag) packString(meta, TAG_SLOTS, input.senderTag, "ascii")
  if (input.memo) packString(meta, MEMO_SLOTS, input.memo, "utf8")
  return meta
}

/** Soft decode: a malformed slot yields an absent field, never a throw. */
export function decodeTransferMeta(meta: readonly FieldLike[] | undefined): TransferMeta {
  if (!meta || meta.length < TRANSFER_META_LEN) return {}
  const fields = meta.map(toFr)
  const out: TransferMeta = {}
  if (!fields[0]!.isZero()) out.requestId = fields[0]!.toString().toLowerCase()
  const tag = unpackString(fields, TAG_SLOTS)
  if (tag && /^[a-z0-9_-]+$/.test(tag)) out.senderTag = tag
  const memo = unpackString(fields, MEMO_SLOTS)
  if (memo) out.memo = memo
  return out
}

function packString(
  meta: Fr[],
  slots: readonly number[],
  value: string,
  enc: "ascii" | "utf8",
): void {
  const bytes = Buffer.from(value, enc)
  if (bytes.length > slots.length * BYTES_PER_FIELD) {
    throw new Error(`transfer meta ${enc} value exceeds ${slots.length * BYTES_PER_FIELD} bytes`)
  }
  slots.forEach((slot, i) => {
    const chunk = bytes.subarray(i * BYTES_PER_FIELD, (i + 1) * BYTES_PER_FIELD)
    if (chunk.length === 0) return
    // Left-pad to 32 bytes: the field value is the big-endian chunk.
    meta[slot] = Fr.fromBuffer(Buffer.concat([Buffer.alloc(32 - chunk.length), chunk]))
  })
}

function unpackString(fields: Fr[], slots: readonly number[]): string | undefined {
  const bytes = Buffer.concat(slots.map((slot) => stripLeadingZeros(fields[slot]!.toBuffer())))
  if (bytes.length === 0) return undefined
  try {
    return new TextDecoder("utf-8", { fatal: true }).decode(bytes)
  } catch {
    return undefined
  }
}

function stripLeadingZeros(buf: Buffer): Buffer {
  let i = 0
  while (i < buf.length && buf[i] === 0) i++
  return buf.subarray(i)
}

function toFr(v: FieldLike): Fr {
  if (v instanceof Fr) return v
  if (Buffer.isBuffer(v)) return Fr.fromBuffer(v)
  if (typeof v === "object") return v.toField()
  return new Fr(v)
}
