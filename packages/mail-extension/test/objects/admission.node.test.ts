/**
 * Check the keys embedded in the executable objects root. Noir omits constants-only keys.nr from
 * file_map, so matching source maps and a regenerated root vkey cannot detect stale child pins.
 * This executes the admission constraints only: dummy child proofs are not verified by ACVM.
 * Actual recursive proof verification and settlement are covered by the complete PDF tests.
 */
import { Noir } from "@aztec/noir-noir_js"
import { poseidon2Hash } from "@zkpassport/poseidon2"
import { expect, it } from "vitest"

import { OBJECTS_STEP_CIRCUITS, PAGES_TAG } from "../../src/prove/objects/constants"
import { emptyState, stateCommit, stateInputs } from "../../src/prove/objects/state"
import { LEAF_PROOF_SIZE } from "../../src/prove/tree/constants"
import { toField } from "../../src/prove/tree/field"
import { createNodePort, readArtifact } from "../tree/nodePort"

it("the executable objects root admits the current child keys and their exact set", async () => {
  const port = await createNodePort({ threads: 16 })
  try {
    const keys = await Promise.all(OBJECTS_STEP_CIRCUITS.map((circuit) => port.vk(circuit)))
    const keysCommit = poseidon2Hash(keys.map((key) => BigInt(key.hash)))
    const last = emptyState()
    last.fileLen = 1
    last.pageCount = 1
    const inputs = {
      left: { state_in: toField(0), state_out: toField(1), keys_commit: toField(keysCommit) },
      left_proof: Array<string>(LEAF_PROOF_SIZE).fill(toField(0)),
      left_vk: keys[0]!.fields,
      right: { state_in: toField(1), state_out: toField(stateCommit(last)), keys_commit: toField(keysCommit) },
      right_proof: Array<string>(LEAF_PROOF_SIZE).fill(toField(0)),
      right_vk: keys[5]!.fields,
      last: stateInputs(last),
    }
    const root = new Noir(readArtifact("objects"))
    for (const key of keys) {
      const { returnValue } = await root.execute({ ...inputs, left_vk: key.fields } as never)
      expect((returnValue as string[]).map(BigInt)).toEqual([0n, PAGES_TAG, 0n, 1n])
    }
    await expect(root.execute({
      ...inputs,
      left: { ...inputs.left, keys_commit: toField(keysCommit + 1n) },
      right: { ...inputs.right, keys_commit: toField(keysCommit + 1n) },
    } as never)).rejects.toThrow("objects step names other keys")
  } finally {
    await port.dispose()
  }
}, 300_000)
