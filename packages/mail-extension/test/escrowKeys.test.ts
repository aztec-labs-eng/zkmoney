/**
 * The escrow's circuit key commitments against the committed archives.
 *
 * `PaylinkInvoice` holds each admitted lane's key commitment as a constant (`circuit_keys.nr`).
 * Repacking metadata invalidates the archive binding without changing the verification key;
 * changed bytecode can invalidate both. The digest check is instant; `PROVE=1` derives every key.
 */

import { describe, expect, it } from "vitest"

import { archiveDigest, deriveLaneKeys, ESCROW_LANES, readLaneKeys } from "../scripts/escrowKeys"

describe("the escrow's circuit keys", () => {
  it("admits every implemented lane, including the folded PDF body", () => {
    expect(ESCROW_LANES).toEqual([
      { constant: "LEAF_VKEY_HASH", circuit: "leaf" },
      { constant: "LEAF_FINAL_VKEY_HASH", circuit: "leafFinal" },
      { constant: "LEAF_B64_VKEY_HASH", circuit: "leafB64" },
      { constant: "INFLATE_VKEY_HASH", circuit: "inflate" },
      { constant: "PAGE_VKEY_HASH", circuit: "pageFigures" },
      { constant: "PAGE_NODE_VKEY_HASH", circuit: "pageNode" },
      { constant: "LEAF_B64_BOUND_VKEY_HASH", circuit: "leafB64Bound" },
      { constant: "OBJECTS_VKEY_HASH", circuit: "objects" },
      { constant: "PAYOUT_VKEY_HASH", circuit: "payout" },
      { constant: "PDF_LEAF_VKEY_HASH", circuit: "leafBound" },
      { constant: "PDF_FINAL_VKEY_HASH", circuit: "leafFinalBound" },
      { constant: "PDF_BASE64_VKEY_HASH", circuit: "leafB64BoundV2" },
      { constant: "PDF_BODY_NODE_VKEY_HASH", circuit: "bodyNode" },
    ])
  })

  it("were generated from the archives committed today", () => {
    for (const lane of readLaneKeys()) {
      expect(lane.commitment, lane.constant).not.toBeNull()
      if (!lane.circuit) continue
      expect(BigInt(lane.commitment!), `${lane.constant} has no admitted key`).not.toBe(0n)
      expect(lane.archive, `${lane.constant} is stale: run pnpm escrow:keys`).toBe(
        archiveDigest(lane.circuit),
      )
    }
  })

  it.runIf(process.env.PROVE === "1")(
    "are the commitments of those archives' keys",
    async () => {
      const held = readLaneKeys()
      for (const lane of await deriveLaneKeys()) {
        expect(held.find((h) => h.constant === lane.constant)?.commitment, lane.constant).toBe(
          lane.commitment,
        )
      }
    },
    600_000,
  )
})
