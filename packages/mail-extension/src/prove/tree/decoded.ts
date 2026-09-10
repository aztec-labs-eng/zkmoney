/**
 * Where a base64 chunk's decoded bytes sit in the attachment, and back.
 *
 * A base64 leaf publishes a window of ITS decoded bytes: `decoded_offset` counts from the first
 * byte the leaf decodes, the chunk's first quartet-aligned character. The inflate proof carries the
 * same offset and the escrow holds the two equal, so whoever hands the inflate proof its span has
 * to speak the chunk's frame. This maps an attachment offset into it, or says why it cannot: the
 * bytes are in the swept head before the first base64 chunk, the window straddles two chunks, or
 * it is wider than `STREAM_WINDOW`.
 *
 * Line breaks are payload characters to the leaf and nothing to the decoder, and a quartet cut by a
 * chunk edge is decoded by neither side, so a chunk's decoded range is the whole quartets of its
 * own characters from its head skip on.
 */

import { STREAM_WINDOW } from "../inflate/claim"
import { type ChunkPlan, type LeafPlan, payloadOrigin } from "./plan"

const isBreak = (c: number): boolean => c === 13 || c === 10

/** Payload characters in `body[from, to)`: the admitted bytes that are not line breaks. */
function characters(body: Uint8Array, from: number, to: number): number {
  let n = 0
  for (let i = from; i < to; i++) if (!isBreak(body[i])) n++
  return n
}

/** Attachment offset of the first byte the chunk's leaf decodes. */
export function decodedOrigin(body: Uint8Array, chunk: ChunkPlan): number {
  const first = chunk.start + (chunk.headSkip ?? 0)
  const before = characters(body, payloadOrigin(body, chunk.start), first)
  if (before % 4 !== 0) throw new Error("chunk head skip does not land on a quartet")
  return (before / 4) * 3
}

/** Decoded bytes the chunk's leaf holds: its whole quartets from the head skip to its end. */
export function decodedLength(body: Uint8Array, chunk: ChunkPlan): number {
  const first = chunk.start + (chunk.headSkip ?? 0)
  return Math.floor(characters(body, first, chunk.start + chunk.len) / 4) * 3
}

export type DecodedWindow =
  | { chunk: ChunkPlan; decodedOffset: number; decodedLen: number }
  | { refusal: string }

/** The chunk whose leaf can publish attachment bytes `[offset, offset + len)`, and where in it. */
export function locateDecoded(
  body: Uint8Array,
  plan: LeafPlan,
  offset: number,
  len: number,
): DecodedWindow {
  if (len === 0) return { refusal: "an empty window names no stream" }
  if (len > STREAM_WINDOW) {
    return { refusal: `a ${len}-byte stream is wider than the ${STREAM_WINDOW}-byte window` }
  }
  const chunks = plan.chunks.filter((c) => c.kind === "base64")
  if (chunks.length === 0) return { refusal: "no leaf decodes: the body has no base64 chunk" }
  for (const chunk of chunks) {
    const origin = decodedOrigin(body, chunk)
    const held = decodedLength(body, chunk)
    if (offset >= origin && offset + len <= origin + held) {
      return { chunk, decodedOffset: offset - origin, decodedLen: len }
    }
  }
  const first = decodedOrigin(body, chunks[0])
  if (offset < first) {
    return {
      refusal: `attachment bytes ${offset}..${
        offset + len
      } lie in the swept head: no leaf decodes the first ${first}`,
    }
  }
  return { refusal: `attachment bytes ${offset}..${offset + len} straddle two chunks` }
}
