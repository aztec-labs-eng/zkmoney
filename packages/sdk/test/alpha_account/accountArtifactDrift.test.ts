/**
 * ULT-189 — account class-id drift guard (`assertAccountArtifactPinned`).
 *
 * The wallet derives a user's on-chain account address from the account
 * contract's class id. A build whose bundled account bytecode drifts from the
 * canonical pinned class id derives a different address than accounts were
 * created at, silently stranding funds. This guard fails loud instead, so the
 * boot path can route to recovery. Only the production `obsidionAccountAlpha`
 * is pinned — the test/simulated variants legitimately have their own class ids.
 */
import { describe, expect, it } from "vitest"
import { AccountArtifactDriftError, DEFAULT_CONTRACTS, getHardcodedArtifact } from "@obsidion/contracts"

import { assertAccountArtifactPinned } from "../../src/obsidion/alpha/account/ObsidionAccountContractManager.js"

describe("assertAccountArtifactPinned (ULT-189)", () => {
  it("passes for the canonical bundled production account artifact", async () => {
    const artifact = await getHardcodedArtifact(DEFAULT_CONTRACTS.obsidionAccountAlpha)
    await expect(
      assertAccountArtifactPinned(artifact, DEFAULT_CONTRACTS.obsidionAccountAlpha),
    ).resolves.toBeUndefined()
  })

  it("throws AccountArtifactDriftError when the production account class id drifts from the pin", async () => {
    // Stand-in for a drifted account build: a different contract's artifact has a
    // different class id than the pinned account class id, so the guard fails loud.
    const drifted = await getHardcodedArtifact(DEFAULT_CONTRACTS.assertedToken)
    await expect(
      assertAccountArtifactPinned(drifted, DEFAULT_CONTRACTS.obsidionAccountAlpha),
    ).rejects.toBeInstanceOf(AccountArtifactDriftError)
  })

  it("does not pin non-production account variants (obsidionAccountAlphaTest)", async () => {
    // The test variant has its own class id and must NOT be pinned to the
    // production value — the guard skips it by contract name.
    const testArtifact = await getHardcodedArtifact(DEFAULT_CONTRACTS.obsidionAccountAlphaTest)
    await expect(
      assertAccountArtifactPinned(testArtifact, DEFAULT_CONTRACTS.obsidionAccountAlphaTest),
    ).resolves.toBeUndefined()
  })
})
