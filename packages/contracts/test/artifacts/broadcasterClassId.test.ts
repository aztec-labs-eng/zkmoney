/**
 * Broadcaster class-id drift sentinel.
 *
 * `EXPECTED_CLASS_ID` is the class id of the pinned broadcaster_contract
 * (packages/contracts/pinned), compiled with `--inliner-aggressiveness 0`.
 *
 * `VERIFY_ONCHAIN_CLASS_ID=1` is the check that matters: it resolves the live instance from the
 * entry `OXIDE_PORTAL` pins in `OXIDE_MANIFEST_URL` and compares the class the wallet's PXE would
 * have to register against. A divergence there means every broadcast fails with "No artifact
 * registered for contract class".
 *
 * Re-pin when the contract SOURCE changes (a redeploy of unchanged source moves the instance
 * but not the class, and needs no edit):
 * 1. Run `pnpm --filter @obsidion/contracts pin:contracts broadcaster_contract`.
 * 2. Run with `VERIFY_ONCHAIN_CLASS_ID=1` to confirm local-build == on-chain, and move
 *    `EXPECTED_CLASS_ID` to the local build. If the two diverge with no pending redeploy,
 *    investigate (toolchain drift or a genuine source-level change).
 */

import { describe, expect, it } from "vitest"
import { getContractClassFromArtifact } from "@aztec-labs/stdlib/contract"

import { getBroadcasterArtifact } from "../../src/services/utils.js"
import { liveInstanceClassId } from "./liveClassId.js"

// zk.money's own class. The class Oxide deployed has no batch call.
const EXPECTED_CLASS_ID = "0x11fa4d4988615d700474977a183ec1408cf9db31c4f2d7202ecfbfc4b0d503c4"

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
