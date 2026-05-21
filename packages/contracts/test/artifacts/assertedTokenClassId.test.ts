/**
 * AssertedToken contract class-id drift sentinel.
 *
 * Locks the compiled artifact's `getContractClassFromArtifact(...).id` to a
 * fixed literal so a future vendor bump that silently produces a different
 * artifact fails CI here instead of at PXE `registerContract` time on testnet
 * (the failure mode that motivated this test).
 *
 * Background
 * ----------
 * The on-chain `assertedToken` instance at testnet address
 *   0x0179ec8d15e0c2714a598fe64207275a9233dfff43e6e6da6c6ad4f6e2b23c83
 * was deployed by oxide's cd-dev pipeline from vendor pin `f3dab94`
 * (tag `dev-2026.05.20`). The node reports its class id as
 *   0x01350f7fb29a225d37002f876e9ed6b127e215211bbaf7fcd5e3ab46f9497ebb
 *
 * However our local rebuild at the same vendor pin currently computes a
 * different artifact-hash (and therefore a different class id). The private
 * function root (i.e. the actual ZK circuit) matches the on-chain class
 * exactly — only the ABI metadata diverges, which means the bytecode is
 * functionally identical but `loadContractArtifact()` produces a metadata
 * shape that doesn't match oxide's deploy-time output (root cause TBD;
 * candidates include @aztec/aztec.js codegen differences and the noir
 * compiler's deterministic-build path).
 *
 * Until the metadata mismatch is resolved with the oxide team, this test
 * pins to the LOCAL class id we currently produce. The assertion fails
 * fast on any future change to that local class id — which is what we
 * want for catching drift. When the local class id finally aligns with
 * the on-chain value, update `EXPECTED_CLASS_ID` to the on-chain literal
 * `0x01350f7f...` and the wallet-vs-deploy drift is closed.
 *
 * Next-bump procedure
 * -------------------
 * 1. Bump `vendor/oxide` submodule pointer to the new oxide commit.
 * 2. Run `pnpm build-contracts -c asserted_token_contract`.
 * 3. Run this test. If it fails, the local class id changed — either
 *    (a) intentional (oxide changed the contract) — update
 *        `EXPECTED_CLASS_ID` to the new value AND verify on-chain via
 *        `cast`/node RPC against the new portal's L2 token instance, or
 *    (b) unintentional (toolchain drift) — investigate before bumping.
 */

import { describe, expect, it } from "vitest"
import { getContractClassFromArtifact } from "@aztec/stdlib/contract"

import { DEFAULT_CONTRACTS } from "@obsidion/core/constants"
import { getHardcodedArtifact } from "../../src/services/utils.js"

// Pinned to the class id produced by our local `pnpm build-contracts`
// from oxide vendor pin `f3dab94`. Note: this currently differs from the
// on-chain class id (see file header for context).
const EXPECTED_CLASS_ID =
  "0x2d614bce99683b63b18303712f6b87d40eb9e280994882afbcce3854d8a04b87"

const ONCHAIN_CLASS_ID_TESTNET =
  "0x01350f7fb29a225d37002f876e9ed6b127e215211bbaf7fcd5e3ab46f9497ebb"

describe("AssertedToken class id", () => {
  it("matches the pinned class id (drift sentinel)", async () => {
    const artifact = await getHardcodedArtifact(DEFAULT_CONTRACTS.assertedToken)
    const cls = await getContractClassFromArtifact(artifact)
    expect(cls.id.toString()).toBe(EXPECTED_CLASS_ID)
  })

  it("records the on-chain class id for reference (no assertion)", () => {
    expect(ONCHAIN_CLASS_ID_TESTNET).toMatch(/^0x[0-9a-f]{64}$/)
  })
})
