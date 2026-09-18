/**
 * SIPABroadcaster class-id drift sentinel.
 *
 * `EXPECTED_CLASS_ID` is the LOCAL-build class id of `vendor/oxide`'s
 * sipa_broadcaster_contract at the vendor pin, compiled with the same
 * `--inliner-aggressiveness 0` flag oxide's deploy pipeline uses.
 *
 * `VERIFY_ONCHAIN_CLASS_ID=1` is the check that matters: it resolves the live instance from the
 * entry `OXIDE_PORTAL` pins in `OXIDE_MANIFEST_URL` and compares the class the wallet's PXE would
 * have to register against. A divergence there means every SIPA boot fails with "No artifact
 * registered for contract class".
 *
 * Re-pin when oxide changes the contract SOURCE (a redeploy of unchanged source moves the instance
 * but not the class, and needs no edit):
 * 1. Bump `vendor/oxide` to the new deploy commit.
 * 2. Run `pnpm build-contracts -c sipa_broadcaster_contract`.
 * 3. Run with `VERIFY_ONCHAIN_CLASS_ID=1` to confirm local-build == on-chain, and move
 *    `EXPECTED_CLASS_ID` to the local build. If the two diverge with no pending redeploy,
 *    investigate (toolchain drift or a genuine source-level change).
 */

import { describe, expect, it } from "vitest"
import { getContractClassFromArtifact } from "@aztec/stdlib/contract"

import { getSipaBroadcasterArtifact } from "../../src/services/utils.js"
import { liveInstanceClassId } from "./liveClassId.js"

// Pinned at vendor/oxide 4050c5df. Every broadcast_l1_operation_* entrypoint takes a `condition`
// (kind, token, recipient) gating when a relayer may execute the operation, and the L1-operation
// metadata carries it. The class id commits to the private function signatures, so the new argument
// moves it. The SIPA intent tier sizes (8 / 80 / 800 payload fields) and the registration payload
// are unchanged.
// VERIFY_ONCHAIN_CLASS_ID can't confirm here yet: this broadcaster isn't deployed to staging.
const EXPECTED_CLASS_ID = "0x01fd1bc54ab8657016b35ac2dc71bb0689bdffa9134ef41f889d5c725802024c"

const verifyOnChain = process.env.VERIFY_ONCHAIN_CLASS_ID === "1"

describe("SIPABroadcaster class id", () => {
  it("matches the pinned class id (drift sentinel)", async () => {
    const artifact = await getSipaBroadcasterArtifact()
    const cls = await getContractClassFromArtifact(artifact)
    expect(cls.id.toString()).toBe(EXPECTED_CLASS_ID)
  })

  it.runIf(verifyOnChain)(
    "matches the class the live staging instance runs",
    async () => {
      const { classId } = await liveInstanceClassId("l2SipaBroadcaster")
      expect(classId).toBe(EXPECTED_CLASS_ID)
    },
    30_000,
  )
})
