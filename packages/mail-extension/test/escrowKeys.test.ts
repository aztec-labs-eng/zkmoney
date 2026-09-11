/**
 * The escrow's circuit key commitments against the committed archives.
 *
 * `PaylinkEmail` holds each lane's key commitment as a constant (`circuit_keys.nr`), so an archive
 * repacked without `pnpm escrow:keys` leaves the escrow refusing every proof of that circuit. The
 * digest check is instant; `PROVE=1` derives every key again.
 */

import { describe, expect, it } from "vitest"

import { archiveDigest, deriveLaneKeys, readLaneKeys } from "../scripts/escrowKeys"

describe("the escrow's circuit keys", () => {
  it("were generated from the archives committed today", () => {
    for (const lane of readLaneKeys()) {
      expect(lane.commitment, lane.constant).not.toBeNull()
      if (!lane.circuit) continue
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
