/**
 * ObsidionAccountAlpha class-id drift sentinel (ULT-189).
 *
 * The wallet derives a user's on-chain account address from the account
 * contract's class id. If a release changes the account bytecode, the class id
 * changes, the derived address moves, and existing users are silently stranded
 * (or, on recovery, a fresh empty address is stored while funds stay trapped at
 * the original). This pins the bundled account artifact's class id so any
 * bytecode bump turns CI red instead of shipping a fund-stranding release.
 *
 * Re-pin ONLY on a deliberate account-contract change, together with the
 * migration story: bump the account bytecode, run the class-id snapshot
 * refresh (`pnpm tsx packages/backend/scripts/deploy.ts … --recompilePaylinks`,
 * which now also rewrites EXPECTED_OBSIDION_ACCOUNT_ALPHA_CLASS_ID), and only
 * then update this pin. A change here with no intended account redeploy means
 * unintended bytecode drift — investigate before advancing the pin.
 */

import { describe, expect, it } from "vitest"
import { getContractClassFromArtifact } from "@aztec/stdlib/contract"

import { DEFAULT_CONTRACTS, EXPECTED_OBSIDION_ACCOUNT_ALPHA_CLASS_ID } from "@obsidion/core/constants"
import { getHardcodedArtifact } from "../../src/services/utils.js"

describe("ObsidionAccountAlpha class id", () => {
  it("matches the pinned class id (drift sentinel)", async () => {
    const artifact = await getHardcodedArtifact(DEFAULT_CONTRACTS.obsidionAccountAlpha)
    const cls = await getContractClassFromArtifact(artifact)
    expect(cls.id.toString()).toBe(EXPECTED_OBSIDION_ACCOUNT_ALPHA_CLASS_ID)
  })
})
