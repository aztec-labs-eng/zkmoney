/**
 * `keyCommitment` against the circuit's own `invoice_claim::recursion::commit`.
 *
 * The escrow's proof-tier registry admits this value and the escrow recomputes it in-circuit from
 * the key it verifies against — so if the two implementations of Poseidon2 ever disagreed, every
 * admitted key would be refused and nothing else would say why. The vector is
 * `commit([1, 2, ..., VKEY_SIZE])` printed by that Noir function.
 */

import { describe, expect, it } from "vitest"
import { Barretenberg } from "@aztec/bb.js"
import { VKEY_SIZE } from "../../src/prove/tree/constants"
import { keyCommitment, toField } from "../../src/prove/tree/field"

const NOIR = "0x0ab308d492a3f8af70845a8ba6ad7896f076d7ad3ffe6e32ce145a0345cc9e98"

describe("keyCommitment", () => {
  it("is the value the circuit computes over the same key", async () => {
    const api = await Barretenberg.new({})
    try {
      const vkey = Array.from({ length: VKEY_SIZE }, (_, i) => toField(i + 1))
      expect(await keyCommitment(api, vkey)).toBe(NOIR)
    } finally {
      await api.destroy()
    }
  }, 120_000)
})
