/**
 * ObsidionAccountAlpha class-id drift sentinel.
 *
 * Account addresses derive from the account contract's class id, so a bytecode
 * change moves every existing user's derived address and strands their funds.
 * Pinning the bundled artifact's class id turns any drift CI-red instead of
 * shipping a fund-stranding release.
 *
 * Re-pin ONLY on a deliberate account-contract change: bump the bytecode, refresh
 * the snapshot (`pnpm tsx packages/backend/scripts/deploy.ts ... --recompilePaylinks`,
 * which rewrites EXPECTED_OBSIDION_ACCOUNT_ALPHA_CLASS_ID), then update the pin. A
 * change here with no intended redeploy is unintended drift — investigate first.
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
