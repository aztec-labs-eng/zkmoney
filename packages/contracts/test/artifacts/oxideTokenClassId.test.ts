/**
 * The bundled token artifact keeps the reviewed deployed class identity.
 * Its source provenance is recorded in pinned/pins.json and contracts/libs/oxide-legacy.
 * VERIFY_ONCHAIN_CLASS_ID=1 also checks the instance selected by OXIDE_MANIFEST_URL and OXIDE_PORTAL.
 * New token classes resolve through the reviewed artifact catalog without replacing this artifact.
 */

import { describe, expect, it } from "vitest"
import { getContractClassFromArtifact } from "@aztec-labs/stdlib/contract"

import { DEFAULT_CONTRACTS } from "@obsidion/core/constants"
import { getHardcodedArtifact } from "../../src/services/utils.js"
import { liveInstanceClassId } from "./liveClassId.js"

// Accepted risk: the unconditional test below proves only that the built artifact derives this id.
// Nothing in CI compares it against a live deployment, so an artifact that does not match the
// deployed class reaches a release unless somebody runs the second test by hand.
const EXPECTED_CLASS_ID = "0x0965d791252cb7ccd03c94f8641beac364fdc81cd2326371463b65e4fd9717fe"

const verifyOnChain = process.env.VERIFY_ONCHAIN_CLASS_ID === "1"

describe("OxideToken class id", () => {
  it("matches the pinned class id (drift sentinel)", async () => {
    const artifact = await getHardcodedArtifact(DEFAULT_CONTRACTS.oxideToken)
    const cls = await getContractClassFromArtifact(artifact)
    expect(cls.id.toString()).toBe(EXPECTED_CLASS_ID)
  })

  it.runIf(verifyOnChain)(
    "matches the class the live staging instance runs",
    async () => {
      const { classId } = await liveInstanceClassId("l2Token")
      expect(classId).toBe(EXPECTED_CLASS_ID)
    },
    30_000,
  )
})
