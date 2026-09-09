/**
 * What the tree refuses at PROVING time.
 *
 * `orchestrate.ts` pre-checks the fold rules so a doomed node costs a millisecond, and these tests
 * go around that pre-check and let the CIRCUIT answer, because the pre-check is a convenience and
 * the circuit is the guarantee.
 *
 * What is NOT here, deliberately: a child whose proof does not match its key. That one proves
 * happily and only fails verification, which is `deferred.node.test.ts`.
 */

import { describe, expect, it } from "vitest"
import { createNodePort } from "./nodePort"
import { assertRoundTrip } from "../../src/prove/tree/claim"
import { CHUNK_BYTES, HALO_BACK } from "../../src/prove/tree/constants"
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

const body = () => Uint8Array.from({ length: CHUNK_BYTES + 100 }, (_, i) => 32 + ((i * 37) % 90))

/**
 * Both leaves of a two-chunk body, proved, with no fold attempted.
 *
 * `corrupt` rewrites the left leaf's window before it is proved, which is how a dishonest prover
 * would try to make a chunk read bytes the body does not contain.
 */
async function proveLeaves(
  port: ProvingPort,
  source: Uint8Array,
  corrupt?: (window: Uint8Array) => void,
): Promise<ChildProof[]> {
  const plan = planTree(source.length)
  const keys = {
    leaf: (await port.vk("leaf")).hash,
    finalLeaf: (await port.vk("leafFinal")).hash,
    node: (await port.vk("node")).hash,
  }
  let shaState = Array.from(SHA256_IV)
  const out: ChildProof[] = []
  for (const chunk of plan.chunks) {
    const circuit = chunk.final ? "leafFinal" : "leaf"
    const window = leafWindow(source, chunk)
    if (!chunk.final) corrupt?.(window)
    const result = await port.prove(
      circuit,
      leafInputMap({
        chunk,
        window,
        shaStateIn: shaState,
        candChainIn: CHAIN_START.candChain,
        refStateIn: CHAIN_START.refState,
        inflateBitIn: CHAIN_START.inflateBit,
        keys,
      }),
    )
    const key = await port.vk(circuit)
    out.push({
      claim: assertRoundTrip(result.publicInputs),
      proofFields: result.proofFields,
      vkey: key.fields,
      vkeyHash: key.hash,
    })
    if (!chunk.final) shaState = compressBlocks(shaState, chunkBytes(source, chunk))
  }
  return out
}

describe("the node circuit", () => {
  it(
    "refuses a fold whose halos disagree, in the circuit and not only in the pre-check",
    async () => {
      const port = await createNodePort()
      try {
        // The left leaf reads a forward halo that is not the right chunk's prefix — the shape of
        // every attack the halo exists to stop, since a leaf that reads the wrong bytes past its
        // own end can both miss a figure straddling the edge and manufacture a smaller one.
        const [left, right] = await proveLeaves(port, body(), (window) => {
          window[HALO_BACK + CHUNK_BYTES] ^= 0xff
        })
        await expect(port.prove("node", nodeInputMap(left, right))).rejects.toThrow(
          /left read a forward halo that is not right's prefix/,
        )
      } finally {
        await port.dispose()
      }
    },
    30 * MINUTES,
  )

  it(
    "refuses a child whose key is in no admitted set at all",
    async () => {
      const port = await createNodePort()
      try {
        const [left, right] = await proveLeaves(port, body())
        const nodeKey = await port.vk("node")
        const claim = { ...left.claim, leafVkHash: nodeKey.hash }
        await expect(port.prove("node", nodeInputMap({ ...left, claim }, right))).rejects.toThrow(
          /children disagree on the leaf key|child was not made by a leaf/,
        )
      } finally {
        await port.dispose()
      }
    },
    30 * MINUTES,
  )
})
