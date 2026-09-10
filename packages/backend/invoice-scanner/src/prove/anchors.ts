/**
 * The candidate offsets, sent to the prover as a checked hint.
 *
 * They buy one thing: the prover re-derives them from the bytes it received and answers 409 when
 * they disagree, which is the two services proving different messages saying so out loud instead of
 * quietly. They are never a source of truth — the circuit constrains the candidate set to be every
 * currency figure in the signed body, so a chosen subset has no valid witness.
 *
 * The offsets index the prover's own scan window, which is the first `text/*` leaf of the
 * canonicalised signed body rather than the whole of it. `scanWindow` is imported from the prover
 * for that reason: a second implementation of where the classifier starts reading is a 409 on every
 * multipart message, which is every real invoice.
 *
 * A message whose signature the prover would pick differently gets no anchors at all. Guessing
 * would turn a provable invoice into a permanent 409, and a hint that is only sometimes right is
 * worse than none.
 */

import { scanWindow } from "../../../invoice-prover/src/witness/candidates.js"
import { bodyHash, canonicaliseBody, repairCandidates, signatures } from "../mailcore/dkim.js"
import { candidates } from "../mailcore/classify.js"
import { split } from "../mailcore/mime.js"
import type { ProveAnchors } from "./proverClient.js"

/**
 * `undefined` whenever the choice is not forced: no parse, no signature, an `l=` or expired one in
 * the way, more than one that hashes, or a body no reconstruction verifies.
 */
export function candidateAnchors(raw: Uint8Array, nowSec: number): ProveAnchors | undefined {
  const msg = split(raw)
  if (!msg) return undefined

  // The prover's own skip rules: `l=` lets content be appended after signing, and an expired `x=`
  // is not a live signature. Neither is ever proved, so neither can be the one anchored to.
  const viable = signatures(msg.headers).filter((s) => !s.l && !(s.x && s.x < nowSec))

  const hashed = viable.flatMap((sig) => {
    const hit = repairCandidates(msg.body).find((c) => bodyHash(c.body, sig.bodyCanon) === sig.bh)
    return hit ? [canonicaliseBody(hit.body, sig.bodyCanon)] : []
  })
  if (hashed.length !== 1) return undefined

  // latin1 keeps one character to one byte, so a string index is the byte offset the circuit uses.
  let window: string
  try {
    window = scanWindow(hashed[0]!, msg.headers)
  } catch {
    // A shape the prover refuses outright. It will say so itself, with its own reason.
    return undefined
  }
  const offsets = candidates(window).map((c) => c.offset)
  return offsets.length ? { candidateOffsets: offsets } : undefined
}
