/**
 * Proving the payout half: this address funds a transfer to the committed account.
 *
 * `payoutAttest` verifies Bridge's signature over the delivered bytes inside the circuit and finds
 * the commitment in the bytes it verified, so the proof's `iban_hash` and `commitment` are
 * statements about what was signed and not about anything a prover chose. `readBridgeWebhook` runs
 * the same rule in TypeScript, and the harness compares the two: a disagreement means the browser
 * would offer to pay an account the circuit refuses to prove.
 */

import { dirname, resolve } from "node:path"
import { fileURLToPath } from "node:url"

import { readCircuit } from "../../circuitSource"
import type { BridgePayoutWitness } from "../../src/pay/bridgeWebhook"
import {
  type PayoutArtifact,
  type PayoutProof,
  provePayout as proveWith,
} from "../../src/pay/payoutProof"

const CIRCUITS = resolve(dirname(fileURLToPath(import.meta.url)), "../../../contracts/circuits")

export type { PayoutProof }

/** The harness reads the artifact off disk; the pay page fetches the copy the build bundled. */
export async function provePayout(witness: BridgePayoutWitness): Promise<PayoutProof> {
  const found = readCircuit(CIRCUITS, "payout")
  if (!found) throw new Error(`no payout circuit under ${CIRCUITS}: run pnpm build:circuits`)
  return proveWith(JSON.parse(found.json.toString("utf8")) as PayoutArtifact, witness)
}
