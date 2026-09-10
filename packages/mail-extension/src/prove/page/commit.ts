/**
 * The commitments a page leaf publishes over bytes, mirrored: `invoice_commit::content_absorb` for
 * the content sponge and `invoice_claim::boundary`'s four edge commitments for the drawn text.
 *
 * A value compared across a seam has to be computed by one function on both sides of it, so each
 * of these is the Noir function line for line, and `test/page/prove.test.ts` holds them against the
 * values the compiled leaf publishes.
 */

import { poseidon2Hash } from "@zkpassport/poseidon2"

import { HALO_BACK, HALO_FWD } from "../tree/constants"
import { CONTENT_SEED, HALO_TAG, PACK_BYTES } from "./constants"

/** `bytes[from, from + PACK_BYTES)` packed big-endian, zero where `len` or the array runs out. */
function pack(bytes: Uint8Array, from: number, len: number): bigint {
  let acc = 0n
  for (let j = 0; j < PACK_BYTES; j++) {
    const k = from + j
    const b = k < len && k < bytes.length ? bytes[k]! : 0
    acc = acc * 256n + BigInt(b)
  }
  return acc
}

/**
 * `invoice_commit::content_absorb`: absorb `bytes[0, len)` into a running content state, a pack at
 * a time. Each pack carries its own length, so a chain cut on pack boundaries reaches the state one
 * absorb over the whole reaches.
 */
export function contentAbsorb(state: bigint, bytes: Uint8Array, len: number): bigint {
  let s = state
  for (let from = 0; from < len; from += PACK_BYTES) {
    const packLen = Math.min(PACK_BYTES, len - from)
    s = poseidon2Hash([s, pack(bytes, from, len), BigInt(packLen)])
  }
  return s
}

/** The sponge's final state over a whole stream, from `CONTENT_SEED`. */
export function contentCommit(bytes: Uint8Array): bigint {
  return contentAbsorb(CONTENT_SEED, bytes, bytes.length)
}

/** `invoice_claim::boundary::halo_commit`: the window packed `PACK_BYTES` to a field, tagged. */
export function haloCommit(bytes: Uint8Array): bigint {
  const fields = Math.ceil(bytes.length / PACK_BYTES)
  const packed: bigint[] = []
  for (let i = 0; i < fields; i++) packed.push(pack(bytes, i * PACK_BYTES, bytes.length))
  return poseidon2Hash([HALO_TAG, poseidon2Hash(packed)])
}

/** `head_commit`: the first `HALO_FWD` bytes of the range, what a left neighbour read forward. */
export function headCommit(window: Uint8Array): bigint {
  return haloCommit(window.subarray(HALO_BACK, HALO_BACK + HALO_FWD))
}

/** `fwd_halo_commit`: the `HALO_FWD` bytes read past the range's end. */
export function fwdHaloCommit(window: Uint8Array, len: number): bigint {
  return haloCommit(window.subarray(HALO_BACK + len, HALO_BACK + len + HALO_FWD))
}

/** `tail_commit`: the last `HALO_BACK` bytes of the range, what a right neighbour read back. */
export function tailCommit(window: Uint8Array, len: number): bigint {
  return haloCommit(window.subarray(len, len + HALO_BACK))
}

/** `back_halo_commit`: the `HALO_BACK` bytes read before the range's start. */
export function backHaloCommit(window: Uint8Array): bigint {
  return haloCommit(window.subarray(0, HALO_BACK))
}

export const zeroFwdHalo = (): bigint => haloCommit(new Uint8Array(HALO_FWD))
export const zeroBackHalo = (): bigint => haloCommit(new Uint8Array(HALO_BACK))
