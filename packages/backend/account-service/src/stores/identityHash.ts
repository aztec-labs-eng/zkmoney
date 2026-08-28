/**
 * Keyed hashing for identity columns: stored L1 addresses are HMAC(pepper, label ‖ NUL ‖ bytes),
 * never raw — the column is equality-only, so a keyed digest costs nothing, and an unkeyed one is
 * brute-forceable. The label keeps this digest space separate from the rate limiter's, which
 * shares the pepper. Rotating the pepper orphans stored digests — claim replays read as conflict
 * — until the retention sweep clears them.
 */

import { createHmac } from "crypto"

/** Test mode has no configured pepper; a fixed value keeps dev hashes stable across restarts. */
export const INSECURE_TEST_PEPPER = "insecure-test-pepper"

/** Separates label from input in the HMAC preimage; cannot occur in a label. */
const SEPARATOR = Buffer.from([0])

export type IdentityHashLabel = "domain-claims:user-address"

export class IdentityHasher {
  constructor(private readonly pepper: string) {
    if (!pepper) {
      throw new Error(
        "identity pepper is required — a stored digest of an L1 address must be keyed",
      )
    }
  }

  hash(label: IdentityHashLabel, bytes: Buffer): Buffer {
    return createHmac("sha256", this.pepper).update(label).update(SEPARATOR).update(bytes).digest()
  }
}
