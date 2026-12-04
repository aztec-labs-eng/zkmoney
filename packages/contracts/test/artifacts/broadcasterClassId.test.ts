/**
 * Broadcaster class-id drift sentinel.
 *
 * `EXPECTED_CLASS_ID` is the class id of the pinned broadcaster_contract
 * (packages/contracts/pinned), compiled with the same
 * `--inliner-aggressiveness 0` flag oxide's deploy pipeline uses.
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

// Oxide's pin of the Broadcaster source at oxide a68f12206 (aztec 6.0.0), which moved here with the same
// bytes. Every deployment from that source runs this class.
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
