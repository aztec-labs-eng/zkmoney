/**
 * A leaf that read bytes the body does not contain, caught at the seam.
 *
 * The halo is what lets a chunk see a figure that straddles its own edge, and it is only worth
 * anything if the bytes in it are the neighbour's real bytes. Nothing inside a leaf can check that
 * — it is the escrow's `fold` that holds each side's commitment against the other's — so this
 * proves two leaves for real, one over a corrupted window, and shows the seam refusing them.
 *
 * The circuit-side half of the same rule is `invoice_claim`'s own
 * `fold_rejects_a_forged_forward_halo`, which runs without proving. This is the half that needs a
 * real leaf: that a corrupted window really does move `fwd_halo_commit` away from the neighbour's
 * `head_commit`, rather than being absorbed somewhere.
 */

import { describe, expect, it } from "vitest"
import { createNodePort } from "./nodePort"
import { assertRoundTrip, foldClaims, foldFailure } from "../../src/prove/tree/claim"
import { CHUNK_BYTES, HALO_BACK } from "../../src/prove/tree/constants"
import { compressBlocks, SHA256_IV } from "../../src/prove/tree/sha256"
import { planLeaves } from "../../src/prove/tree/plan"
import type { ProvingPort } from "../../src/prove/tree/port"
import { CHAIN_START, type LeafProof, leafInputMap } from "../../src/prove/tree/witness"
import { chunkBytes, leafWindow } from "../../src/prove/tree/window"

const MINUTES = 60_000

const body = () => Uint8Array.from({ length: CHUNK_BYTES + 100 }, (_, i) => 32 + ((i * 37) % 90))

/**
 * Both leaves of a two-chunk body, proved, with no seam checked.
 *
 * `corrupt` rewrites the interior leaf's window before it is proved, which is how a dishonest
 * prover would try to make a chunk read bytes the body does not contain.
 */
async function proveBoth(
  port: ProvingPort,
  source: Uint8Array,
  corrupt?: (window: Uint8Array) => void,
): Promise<LeafProof[]> {
  const plan = planLeaves(source)
  let shaState = Array.from(SHA256_IV)
  const out: LeafProof[] = []
  for (const chunk of plan.chunks) {
    const final = chunk.kind === "final"
    const circuit = final ? "leafFinal" : "leaf"
    const window = leafWindow(source, chunk)
    if (!final) corrupt?.(window)
    const result = await port.prove(
      circuit,
      leafInputMap({
        chunk,
        window,
        shaStateIn: shaState,
        candChainIn: CHAIN_START.candChain,
        refStateIn: CHAIN_START.refState,
        inflateBitIn: CHAIN_START.inflateBit,
      }),
    )
    out.push({ claim: assertRoundTrip(result.publicInputs), proofFields: result.proofFields })
    if (!final) shaState = compressBlocks(shaState, chunkBytes(source, chunk))
  }
  return out
}

describe("a leaf that read the wrong bytes past its own end", () => {
  it(
    "publishes a forward halo its neighbour's head does not match",
    async () => {
      const port = await createNodePort()
      try {
        // The interior leaf reads a forward halo that is not the final chunk's prefix — the shape
        // of every attack the halo exists to stop, since a leaf that reads the wrong bytes past its
        // own end can both miss a figure straddling the edge and manufacture a smaller one.
        const [left, right] = await proveBoth(port, body(), (window) => {
          window[HALO_BACK + CHUNK_BYTES] ^= 0xff
        })
        expect(foldFailure(left.claim, right.claim)).toMatch(
          /left read a forward halo that is not right's prefix/,
        )
        expect(() => foldClaims([left.claim, right.claim])).toThrow(/forward halo/)
      } finally {
        await port.dispose()
      }
    },
    30 * MINUTES,
  )

  it(
    "leaves an honest pair joining cleanly",
    async () => {
      const port = await createNodePort()
      try {
        const [left, right] = await proveBoth(port, body())
        expect(foldFailure(left.claim, right.claim)).toBeNull()
        expect(foldClaims([left.claim, right.claim]).chunkCount).toBe(2)
      } finally {
        await port.dispose()
      }
    },
    30 * MINUTES,
  )
})
