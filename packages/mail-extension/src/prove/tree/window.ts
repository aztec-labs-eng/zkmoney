/**
 * The bytes one leaf holds: `[HALO_BACK | chunk | HALO_FWD]`.
 *
 * The halos are the neighbours' real bytes, and off either end of the body they are zero — which is
 * what the monolithic `Body` yields at those indices, and what the root pins the two open ends to.
 * Nothing here is trusted: `fold` checks each halo against the neighbour's own commitment over the
 * same bytes, so a window built from the wrong offsets fails at the seam.
 */

import { HALO_BACK, HALO_FWD, LEAF_WINDOW } from "./constants"
import type { ChunkPlan } from "./plan"

/** `body[start - HALO_BACK, start + len + HALO_FWD)`, zero-filled where that runs off the body. */
export function leafWindow(body: Uint8Array, chunk: ChunkPlan): Uint8Array {
  if (chunk.start + chunk.len > body.length) throw new Error("chunk runs past the body")
  const window = new Uint8Array(LEAF_WINDOW)
  const from = chunk.start - HALO_BACK
  const to = chunk.start + chunk.len + HALO_FWD
  for (let i = from; i < to; i++) {
    if (i >= 0 && i < body.length) window[i - from] = body[i]
  }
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
