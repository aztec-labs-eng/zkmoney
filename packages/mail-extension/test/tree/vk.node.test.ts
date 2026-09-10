/**
 * The two keys the escrow admits.
 *
 * `PaylinkEmail::deposit_with_invoice` chooses between them by the claim's own `is_final` and holds
 * both to the proof-tier registry — the interior leaf at `ROLE_INVOICE`, the final leaf at
 * `ROLE_INVOICE_FINAL`. Two properties make that sound and neither is checkable inside a circuit:
 * the hashes are a function of the compiled artifacts and nothing else, and the two differ. If they
 * collided, `is_final` would stop selecting anything and a final leaf could stand in for an
 * interior one.
 *
 * The hashes themselves are not pinned here. They live in the registry, which is why rotating a
 * leaf circuit is a registry write rather than a redeploy of every counterfactual escrow. This run
 * prints them, because that list is what a deployment has to admit.
 */

import { describe, expect, it } from "vitest"
import { createNodePort } from "./nodePort"
import { VKEY_SIZE } from "../../src/prove/tree/constants"

describe("verification keys", () => {
  it("are the same on every run", async () => {
    const a = await createNodePort()
    const first = { leaf: (await a.vk("leaf")).hash, leafFinal: (await a.vk("leafFinal")).hash }
    await a.dispose()
    const b = await createNodePort()
    const second = { leaf: (await b.vk("leaf")).hash, leafFinal: (await b.vk("leafFinal")).hash }
    await b.dispose()
    console.log(`admit at ROLE_INVOICE / ROLE_INVOICE_FINAL: ${JSON.stringify(second, null, 2)}`)
    expect(second).toEqual(first)
  }, 600_000)

  it("are two distinct keys of the length the escrow takes", async () => {
    const port = await createNodePort()
    try {
      const leaf = await port.vk("leaf")
      const leafFinal = await port.vk("leafFinal")
      expect(leaf.fields).toHaveLength(VKEY_SIZE)
      expect(leafFinal.fields).toHaveLength(VKEY_SIZE)
      expect(leaf.hash).not.toEqual(leafFinal.hash)
    } finally {
      await port.dispose()
    }
  }, 600_000)
})
