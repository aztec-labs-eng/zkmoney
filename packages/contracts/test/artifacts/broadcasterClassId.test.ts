import { describe, expect, it } from "vitest"
import { getContractClassFromArtifact } from "@aztec-labs/stdlib/contract"

import { getBroadcasterArtifact } from "../../src/services/utils.js"
import { liveInstanceClassId } from "./liveClassId.js"

const EXPECTED_CLASS_ID = "0x24f2762acb13987a767a20c311d980936ed4379147c8bf6db04c193aa93778ae"

const verifyOnChain = process.env.VERIFY_ONCHAIN_CLASS_ID === "1"

describe("Broadcaster class id", () => {
  it("matches the pinned class id (drift sentinel)", async () => {
    const artifact = await getBroadcasterArtifact()
    const cls = await getContractClassFromArtifact(artifact)
    expect(cls.id.toString()).toBe(EXPECTED_CLASS_ID)
  })

  it.runIf(verifyOnChain)(
    "matches the class the live staging instance runs",
    async () => {
      const { classId } = await liveInstanceClassId("l2Broadcaster")
      expect(classId).toBe(EXPECTED_CLASS_ID)
    },
    30_000,
  )
})
