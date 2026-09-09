/**
 * A prover stand-in for the route suites.
 *
 * It records the witness it was handed and returns a proof-shaped answer. It exists to exercise the
 * routing around proving — gates, anchors, limits, response shape — and nothing it returns is a
 * proof of anything. The circuit is what makes an answer true; a fake one is only ever a fixture.
 */

import { PUBLIC_INPUT_NAMES } from "../../src/witness/circuit.js"
import type { Proof, Prover } from "../../src/prover/index.js"
import type { ProveWitness } from "../../src/witness/build.js"

export interface FakeProver extends Prover {
  seen: ProveWitness[]
  /** Held open so a suite can have two proofs in flight at once. */
  release: () => void
}

export function fakeProver(options: { hold?: boolean; publicInputs?: number } = {}): FakeProver {
  const seen: ProveWitness[] = []
  let unblock: () => void = () => {}
  const gate = options.hold
    ? new Promise<void>((resolve) => {
        unblock = resolve
      })
    : Promise.resolve()

  const count = options.publicInputs ?? PUBLIC_INPUT_NAMES.length + 1

  return {
    circuit: "fake",
    seen,
    release: () => unblock(),
    async prove(witness: ProveWitness): Promise<Proof> {
      seen.push(witness)
      await gate
      return {
        proof: ["0x01", "0x02"],
        publicInputs: Array.from({ length: count }, (_, i) => `0x${(i + 1).toString(16)}`),
      }
    },
  }
}
