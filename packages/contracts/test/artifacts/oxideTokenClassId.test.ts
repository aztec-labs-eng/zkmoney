/**
 * OxideToken class-id drift sentinel.
 *
 * `EXPECTED_CLASS_ID` is the LOCAL-build class id of `vendor/oxide`'s
 * oxide_token_contract at the vendor pin, compiled with the same
 * `--inliner-aggressiveness 0` flag oxide's cd-dev pipeline uses.
 *
 * `VERIFY_ONCHAIN_CLASS_ID=1` checks the local build against the class the live instance runs,
 * resolved from the entry `OXIDE_PORTAL` pins in `OXIDE_MANIFEST_URL`. That check is the one that matters —
 * a divergence there breaks every oxide-token read and send.
 *
 * Re-pin per oxide deployment roll:
 * 1. Bump `vendor/oxide` to the new deploy commit.
 * 2. Run `pnpm build-contracts -c oxide_token_contract`.
 * 3. Run with `VERIFY_ONCHAIN_CLASS_ID=1` to confirm local-build == on-chain.
 * 4. `EXPECTED_CLASS_ID` follows the local build and moves whenever the contract
 *    source does. `LIVE_OXIDE_TOKEN_ADDRESS` follows whichever live deployment
 *    runs the pinned bytecode — repoint it at staging once staging rolls. If the
 *    two diverge with no pending redeploy, investigate (toolchain drift or a
 *    genuine source-level change).
 */

import { describe, expect, it } from "vitest"
import { getContractClassFromArtifact } from "@aztec/stdlib/contract"

import { DEFAULT_CONTRACTS } from "@obsidion/core/constants"
import { getHardcodedArtifact } from "../../src/services/utils.js"
import { liveInstanceClassId } from "./liveClassId.js"

// Pinned at the namespaced-accounting-effects pin (oxide #619/#622): `effects.nr` prefixes every
// effect with `ACCOUNTING_EFFECT_IDENTIFIER`, and that source change moves the class id.
// VERIFY_ONCHAIN_CLASS_ID cannot confirm it yet — the staging cut predates the rework, so the
// deployed token still runs the previous class.
const EXPECTED_CLASS_ID = "0x2afdcb5de9a6405140132a57b08a205447cb5a8f69f69c0409112fd214e52f20"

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
