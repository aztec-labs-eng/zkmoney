import { describe, expect, it } from "vitest"
import { getContractClassFromArtifact } from "@aztec-labs/stdlib/contract"

import { DEFAULT_CONTRACTS } from "@obsidion/core/constants"
import { getHardcodedArtifact } from "../../src/services/utils.js"
import { liveInstanceClassId } from "./liveClassId.js"

const EXPECTED_CLASS_ID = "0x27df40f914de0e4368b39b4d02821d42573dfe703502c3e7a44f5254345f3949"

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
