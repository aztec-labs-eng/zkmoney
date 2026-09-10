/**
 * The bytes one leaf holds: `[HALO_BACK | chunk | HALO_FWD]`.
 *
 * The halos are the neighbours' real bytes, and off either end of the body they are zero — which is
 * what the monolithic `Body` yields at those indices, and what the root pins the two open ends to.
 * Nothing here is trusted: `fold` checks each halo against the neighbour's own commitment over the
 * same bytes, so a window built from the wrong offsets fails at the seam.
 */

import { B64_LEAF_WINDOW, HALO_BACK, HALO_FWD, LEAF_WINDOW } from "./constants"
import { BASE64_PAD, type ChunkPlan } from "./plan"

/** Bytes the leaf of this kind holds. The two kinds differ only in how wide the chunk between the
 *  halos is. */
export function windowWidth(chunk: ChunkPlan): number {
  return chunk.kind === "base64" ? B64_LEAF_WINDOW : LEAF_WINDOW
}

/** `body[start - HALO_BACK, start + len + HALO_FWD)`, zero-filled where that runs off the body. */
export function leafWindow(body: Uint8Array, chunk: ChunkPlan): Uint8Array {
  if (chunk.start + chunk.len > body.length) throw new Error("chunk runs past the body")
  const window = new Uint8Array(windowWidth(chunk))
  const from = chunk.start - HALO_BACK
  const to = chunk.start + chunk.len + HALO_FWD
  for (let i = from; i < to; i++) {
    if (i >= 0 && i < body.length) window[i - from] = body[i]
  }
  // A base64 leaf asserts its whole window from the chunk's first byte on is in the alphabet, and a
  // chunk shorter than `B64_CHUNK_BYTES` leaves a tail past `to` that no reader touches. Zero is not
  // an admitted byte, so the tail is filled with one that is.
  if (chunk.kind === "base64") window.fill(BASE64_PAD, to - from)
  return window
}

/** The chunk's own bytes, for the SHA chain. */
export function chunkBytes(body: Uint8Array, chunk: ChunkPlan): Uint8Array {
  return body.subarray(chunk.start, chunk.start + chunk.len)
}

/** `body[start, start + HALO_FWD)` — what a left neighbour must have read forward. */
export function headBytes(window: Uint8Array): Uint8Array {
  return window.subarray(HALO_BACK, HALO_BACK + HALO_FWD)
}

/** The `HALO_FWD` bytes this chunk reads past its own end. */
export function forwardHalo(window: Uint8Array, len: number): Uint8Array {
  return window.subarray(HALO_BACK + len, HALO_BACK + len + HALO_FWD)
}
