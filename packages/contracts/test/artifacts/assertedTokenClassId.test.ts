/**
 * OxideToken class-id drift sentinel.
 *
 * `EXPECTED_CLASS_ID` is the LOCAL-build class id of `vendor/oxide`'s
 * oxide_token_contract at the vendor pin, compiled with the same
 * `--inliner-aggressiveness 0` flag oxide's cd-dev pipeline uses.
 *
 * `VERIFY_ONCHAIN_CLASS_ID=1` checks the local build against the class the live instance runs,
 * resolved from the staging manifest's `v5.current.l2Token`. That check is the one that matters —
 * a divergence there breaks every asserted-token read and send.
 *
 * Re-pin per oxide deployment roll:
 * 1. Bump `vendor/oxide` to the new deploy commit.
 * 2. Run `pnpm build-contracts -c oxide_token_contract`.
 * 3. Run with `VERIFY_ONCHAIN_CLASS_ID=1` to confirm local-build == on-chain.
 * 4. `EXPECTED_CLASS_ID` follows the local build and moves whenever the contract
 *    source does. `LIVE_ASSERTED_TOKEN_ADDRESS` follows whichever live deployment
 *    runs the pinned bytecode — repoint it at staging once staging rolls. If the
 *    two diverge with no pending redeploy, investigate (toolchain drift or a
 *    genuine source-level change).
 */

import { describe, expect, it } from "vitest"
import { getContractClassFromArtifact } from "@aztec/stdlib/contract"

import { DEFAULT_CONTRACTS } from "@obsidion/core/constants"
import { getHardcodedArtifact } from "../../src/services/utils.js"
import { liveInstanceClassId } from "./liveClassId.js"

const EXPECTED_CLASS_ID = "0x1880067b74c4ef688c9e9f568569a2860471d837417f28a9d3c2240ef61dbb21"

const verifyOnChain = process.env.VERIFY_ONCHAIN_CLASS_ID === "1"

describe("OxideToken class id", () => {
  it("matches the pinned class id (drift sentinel)", async () => {
    const artifact = await getHardcodedArtifact(DEFAULT_CONTRACTS.assertedToken)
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
