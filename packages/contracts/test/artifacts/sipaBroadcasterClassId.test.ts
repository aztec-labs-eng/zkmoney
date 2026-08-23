/**
 * SIPABroadcaster class-id drift sentinel.
 *
 * `EXPECTED_CLASS_ID` is the LOCAL-build class id of `vendor/oxide`'s
 * sipa_broadcaster_contract at the vendor pin, compiled with the same
 * `--inliner-aggressiveness 0` flag oxide's deploy pipeline uses.
 *
 * `VERIFY_ONCHAIN_CLASS_ID=1` is the check that matters: it resolves the live instance from the
 * staging manifest's `v5.current.l2SipaBroadcaster` and compares the class the wallet's PXE would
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

// Pinned at the #505 vendor bump: `broadcast_registration_sipa` now takes `recipient` +
// `shared_secret_salt` and delivers a recipient SIPANote carrying the `registration` commitment as
// two u128 limbs — the source change moves the class id. VERIFY_ONCHAIN_CLASS_ID can't confirm here
// yet — the #505 instance isn't deployed.
const EXPECTED_CLASS_ID = "0x0fc5d5d1b42968883dbdee8fc611439fcec5dfdac036474e50fc61c0d7c025d6"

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
