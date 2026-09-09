/**
 * What a recursive verification decides at PROVING time, and what it defers.
 *
 * This is the question the whole orchestrator hangs off: if a node refuses to prove over a bad
 * child, the tree is self-checking and nothing has to be verified until the root goes on chain. If
 * it does not, every proof the tree makes is worthless until somebody verifies it, and the
 * orchestrator has to do that itself.
 */

import { describe, expect, it } from "vitest"
import { createNodePort } from "./nodePort"
import { assertRoundTrip } from "../../src/prove/tree/claim"
import { CHUNK_BYTES } from "../../src/prove/tree/constants"
import { compressBlocks, SHA256_IV } from "../../src/prove/tree/sha256"
import { planTree } from "../../src/prove/tree/plan"
import type { ProvingPort } from "../../src/prove/tree/port"
import {
  CHAIN_START,
  type ChildProof,
  leafInputMap,
  nodeInputMap,
} from "../../src/prove/tree/witness"
import { chunkBytes, leafWindow } from "../../src/prove/tree/window"

const MINUTES = 60_000

const makeBody = () =>
  Uint8Array.from({ length: CHUNK_BYTES + 100 }, (_, i) => 32 + ((i * 37) % 90))

async function proveLeaves(port: ProvingPort, body: Uint8Array): Promise<ChildProof[]> {
  const plan = planTree(body.length)
  const keys = {
    leaf: (await port.vk("leaf")).hash,
    finalLeaf: (await port.vk("leafFinal")).hash,
    node: (await port.vk("node")).hash,
  }
  let shaState = Array.from(SHA256_IV)
  const out: ChildProof[] = []
  for (const chunk of plan.chunks) {
    const circuit = chunk.final ? "leafFinal" : "leaf"
    const result = await port.prove(
      circuit,
      leafInputMap({
        chunk,
        window: leafWindow(body, chunk),
        shaStateIn: shaState,
        candChainIn: CHAIN_START.candChain,
        refStateIn: CHAIN_START.refState,
        inflateBitIn: CHAIN_START.inflateBit,
        keys,
      }),
    )
    expect(await port.verify(circuit, result)).toBe(true)
    const key = await port.vk(circuit)
    out.push({
      claim: assertRoundTrip(result.publicInputs),
      proofFields: result.proofFields,
      vkey: key.fields,
      vkeyHash: key.hash,
    })
    if (!chunk.final) shaState = compressBlocks(shaState, chunkBytes(body, chunk))
  }
  return out
}

describe("recursive verification", () => {
  it(
    "defers the child's pairing check into the parent, so a bad child still proves",
    async () => {
      const port = await createNodePort((m) => console.log(m))
      try {
        const [left, right] = await proveLeaves(port, makeBody())

        const honest = await port.prove("node", nodeInputMap(left, right))
        expect(await port.verify("node", honest)).toBe(true)
        console.log("honest node verifies")

        // The interior leaf's proof, handed over against the FINAL leaf's key. Both keys are in the
        // set `verify_child` admits, so the membership check in front of the verification passes
        // and only the verification itself can catch this.
        const wrong = await port.vk("leafFinal")
        const swapped = { ...left, vkey: wrong.fields, vkeyHash: wrong.hash }
        const forged = await port.prove("node", nodeInputMap(swapped, right))
        console.log("node with a swapped child key PROVED")
        expect(await port.verify("node", forged)).toBe(false)
        console.log("...and that proof does not verify")
      } finally {
        await port.dispose()
      }
    },
    30 * MINUTES,
  )
})
