/**
 * Proving the payout half: this address funds a transfer to that IBAN.
 *
 * `duePayoutAttest` verifies the Ed25519 signature over the delivered bytes inside the circuit and
 * reads both fields out of the bytes it verified, so the proof's `iban_hash` is a statement about
 * the account DUE signed for and not about anything a prover chose. `readDueWebhook` runs the same
 * rule in TypeScript, and the harness compares the two: a disagreement means the browser would
 * offer to pay an account the circuit refuses to prove.
 */

import { readFileSync } from "node:fs"
import { dirname, resolve } from "node:path"
import { fileURLToPath } from "node:url"

import type { DuePayoutWitness } from "../../src/pay/dueWebhook"
import {
  type PayoutArtifact,
  type PayoutProof,
  provePayout as proveWith,
} from "../../src/pay/payoutProof"

const ARTIFACT = resolve(
  dirname(fileURLToPath(import.meta.url)),
  "../../../contracts/circuits/duePayoutAttest/target/duePayoutAttest.json",
)

export type { PayoutProof }

/** The harness reads the artifact off disk; the pay page fetches the copy the build bundled. */
export async function provePayout(witness: DuePayoutWitness, pem: string): Promise<PayoutProof> {
  const artifact = JSON.parse(readFileSync(ARTIFACT, "utf8")) as PayoutArtifact
  return proveWith(artifact, witness, pem)
}
