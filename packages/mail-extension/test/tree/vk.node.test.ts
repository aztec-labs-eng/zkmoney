/**
 * The keys the escrow admits, one per leaf kind.
 *
 * `PaylinkEmail::deposit_with_invoice` chooses between them by the claim's own `kind` and holds each
 * to the proof-tier registry — the interior leaf at `ROLE_INVOICE`, the final leaf at
 * `ROLE_INVOICE_FINAL`, the base64 leaf at `ROLE_INVOICE_B64`. Two properties make that sound and
 * neither is checkable inside a circuit: the hashes are a function of the compiled artifacts and
 * nothing else, and they are all distinct. If any two collided, `kind` would stop selecting anything
 * and a leaf could stand in for another — a base64 leaf, which sweeps no offset, standing in for an
 * interior one would hand the prover a range nobody looked at.
 *
 * The hashes themselves are not pinned here. They live in the registry, which is why rotating a
 * leaf circuit is a registry write rather than a redeploy of every counterfactual escrow. This run
 * prints them, because that list is what a deployment has to admit.
 */

import { describe, expect, it } from "vitest"
import { createNodePort } from "./nodePort"
import { VKEY_SIZE } from "../../src/prove/tree/constants"
import type { CircuitId, ProvingPort } from "../../src/prove/tree/port"

const CIRCUITS: CircuitId[] = ["leaf", "leafFinal", "leafB64"]

async function hashes(port: ProvingPort): Promise<Record<string, string>> {
  const out: Record<string, string> = {}
  for (const circuit of CIRCUITS) out[circuit] = (await port.vk(circuit)).hash
  return out
}

describe("verification keys", () => {
  it("are the same on every run", async () => {
    const a = await createNodePort()
    const first = await hashes(a)
    await a.dispose()
    const b = await createNodePort()
    const second = await hashes(b)
    await b.dispose()
    console.log(
      `admit at ROLE_INVOICE / ROLE_INVOICE_FINAL / ROLE_INVOICE_B64: ${JSON.stringify(
        second,
        null,
        2,
      )}`,
    )
    expect(second).toEqual(first)
  }, 900_000)

  it("are three distinct keys of the length the escrow takes", async () => {
    const port = await createNodePort()
    try {
      const keys = []
      for (const circuit of CIRCUITS) {
        const key = await port.vk(circuit)
        expect(key.fields, `${circuit} vk length`).toHaveLength(VKEY_SIZE)
        keys.push(key.hash)
      }
      expect(new Set(keys).size).toBe(CIRCUITS.length)
    } finally {
      await port.dispose()
    }
  }, 900_000)
})
