/**
 * The signed body, and the window the classifier is allowed to scan.
 *
 * Repair is a SEARCH, and the body hash is the only referee: any reconstruction whose canonicalised
 * form hashes to the signed `bh=` IS the original, since producing a different one is a SHA-256
 * collision. The search itself is the reference's, called not restated; what this module adds is a
 * direct hash of the exact bytes handed to the circuit, so the witness cannot carry a body that
 * merely came out of a search that once matched.
 */

import { createHash } from "node:crypto"

import { SIGNED_MAX_LEN } from "./circuit.js"
import { bodyHash, canonicaliseBody, repairCandidates, type Signature } from "./oracle.js"

/** SHA-256's initial state. What `prefix_state` must be when nothing was pre-hashed. */
export const SHA256_IV: readonly number[] = [
  0x6a09e667, 0xbb67ae85, 0x3c6ef372, 0xa54ff53a, 0x510e527f, 0x9b05688c, 0x1f83d9ab, 0x5be0cd19,
]

export interface BodyWitness {
  prefixState: number[]
  prefixBlocks: number
  /** The canonicalised body, which is the whole scan window. */
  tail: Buffer
}

export interface SignedBody {
  canonical: Buffer
  /** Which reconstruction hashed correctly; null when the delivered bytes did. */
  repair: string | null
}

/**
 * The canonicalised bytes the signature's `bh=` covers, with the gateway's edit undone if it was
 * made. Throws when no reconstruction hashes, which is the reference's "body hash mismatch".
 */
export function canonicalSignedBody(body: string, sig: Signature): SignedBody {
  const hit = repairCandidates(body).find((c) => bodyHash(c.body, sig.bodyCanon) === sig.bh)
  if (!hit) throw new Error("body hash mismatch")
  return {
    canonical: canonicaliseBody(hit.body, sig.bodyCanon),
    repair: hit.name === "none" ? null : hit.name,
  }
}

/**
 * Split the body for partial SHA-256, and hash-check the result.
 *
 * `prefix_blocks` is zero and stays zero. Partial SHA can only pre-consume a PREFIX, and only the
 * tail is returned to the classifier, so every byte moved into the prefix is a byte the candidate
 * scan cannot see — and a prover who could pre-hash a chosen prefix would put the real total in it
 * and offer a convenient figure from what was left. The circuit discharges that obligation on
 * `prefix_blocks == 0`, and anything else needs the prefix bound to a MIME preamble first.
 */
export function bodyWitness(canonical: Buffer, expectedBodyHash: string): BodyWitness {
  const digest = createHash("sha256").update(canonical).digest("base64")
  if (digest !== expectedBodyHash) throw new Error("body hash mismatch")
  if (canonical.length > SIGNED_MAX_LEN) {
    throw new Error(
      `canonicalised body is ${canonical.length} bytes, over the circuit's ${SIGNED_MAX_LEN}`,
    )
  }
  return { prefixState: [...SHA256_IV], prefixBlocks: 0, tail: canonical }
}
