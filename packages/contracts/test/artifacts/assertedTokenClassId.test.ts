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
 * The current on-chain `assertedToken` instance at testnet address
 *   0x27e66af01b88766dca99624beb18c8dca9643735f4015cbb6249002986ed903a
 * was deployed by oxide's cd-dev pipeline on 2026-05-21 from upstream
 * `main` HEAD `6f6cf248ac4f0f760f9daaec97d1cd2fe7d125f9` (tag
 * `dev-2026.05.21-26236772664`). The node reports its
 * `currentContractClassId` as
 *   0x2e022d6ab16157210cbaf708d40504f08769367035a2b7b57074068c15e1c11a
 * while our local build at vendor pin `f3dab94` still computes
 *   0x2d614bce99683b63b18303712f6b87d40eb9e280994882afbcce3854d8a04b87
 * — the divergence is REAL this time, not toolchain drift: between
 * `f3dab94` and `6f6cf248` oxide rewrote the asserted_token contract's
 * signing path (deleted `schnorr.nr`, added `k1_verify.nr` for secp256k1),
 * changed `main.nr`, etc. A vendor bump + rebuild is required to align.
 * Until then PXE `registerContract` against the new instance will fail.
 *
 * History
 * -------
 * - oxide `dev-2026.05.20` (address `0x0179ec8d...`): class id
 *   `0x01350f7f...` — diverged from our local `0x2d614bce...` due to
 *   toolchain drift (ZK circuit matched; ABI metadata didn't).
 * - oxide `dev-2026.05.21-26215132644` / `-26217314039` (commits
 *   `5dbe737` / `71c200dd`): class id `0x2d614bce...` — matched our
 *   local-build class id; the toolchain divergence had closed because
 *   asserted_token noir was unchanged.
 * - oxide `dev-2026.05.21-26236772664` (commit `6f6cf248`): class id
 *   `0x2e022d6a...` — diverged again, this time because the noir source
 *   actually changed. Vendor bump f3dab94 → 6f6cf248 + signer migration
 *   v2 needed before our wallet can register against this instance.
 *
 * The pinned `EXPECTED_CLASS_ID` continues to track our local-build
 * class id (`0x2d614bce...`). The default test passes; the opt-in
 * on-chain check fails — which is the correct signal that a vendor
 * bump is required.
 *
 * On-chain drift check (opt-in)
 * -----------------------------
 * The default sentinel only catches local rebuild drift; an oxide
 * cd-dev redeploy that changes the on-chain class id would still pass
 * CI until the smoke flow fails. To catch that, run with
 * `VERIFY_ONCHAIN_CLASS_ID=1` set in the environment — the second test
 * below queries the configured testnet node's `node_getContract` for
 * the address pinned in `TESTNET_ASSERTED_TOKEN_ADDRESS` and asserts
 * the returned `currentContractClassId` matches `EXPECTED_CLASS_ID`.
 * Run it before kicking off a testnet smoke after any oxide redeploy:
 *
 *   VERIFY_ONCHAIN_CLASS_ID=1 pnpm vitest run \
 *     test/artifacts/assertedTokenClassId.test.ts
 *
 * Next-bump procedure
 * -------------------
 * 1. Bump `vendor/oxide` submodule pointer to the new oxide commit.
 * 2. Run `pnpm build-contracts -c asserted_token_contract`.
 * 3. Run the opt-in on-chain check against the new instance (above).
 * 4. If both the local and on-chain class ids changed in lockstep,
 *    update `EXPECTED_CLASS_ID`, `TESTNET_ASSERTED_TOKEN_ADDRESS`,
 *    and the header to the new values. If they diverge, the toolchain
 *    alignment regressed — investigate before landing the bump (this
 *    is the failure mode this sentinel is here to catch).
 */

import { describe, expect, it } from "vitest"
import { getContractClassFromArtifact } from "@aztec/stdlib/contract"

import { DEFAULT_CONTRACTS } from "@obsidion/core/constants"
import { getHardcodedArtifact } from "../../src/services/utils.js"

// Pinned to the class id produced by our local `pnpm build-contracts`
// from oxide vendor pin `f3dab94`. The on-chain instance at
// `TESTNET_ASSERTED_TOKEN_ADDRESS` currently reports a DIFFERENT class
// id (`0x2e022d6a...`) because oxide rewrote the contract's signing
// path between `f3dab94` and the deployed commit `6f6cf248`. Bumping
// `vendor/oxide` past `6f6cf248` + rebuilding will close the gap.
const EXPECTED_CLASS_ID =
  "0x2d614bce99683b63b18303712f6b87d40eb9e280994882afbcce3854d8a04b87"

const TESTNET_NODE_URL = "https://rpc.testnet.aztec-labs.com"
const TESTNET_ASSERTED_TOKEN_ADDRESS =
  "0x27e66af01b88766dca99624beb18c8dca9643735f4015cbb6249002986ed903a"

const verifyOnChain = process.env.VERIFY_ONCHAIN_CLASS_ID === "1"

describe("AssertedToken class id", () => {
  it("matches the pinned class id (drift sentinel)", async () => {
    const artifact = await getHardcodedArtifact(DEFAULT_CONTRACTS.assertedToken)
    const cls = await getContractClassFromArtifact(artifact)
    expect(cls.id.toString()).toBe(EXPECTED_CLASS_ID)
  })

  it.runIf(verifyOnChain)(
    "matches on-chain currentContractClassId at the testnet instance",
    async () => {
      const response = await fetch(TESTNET_NODE_URL, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          jsonrpc: "2.0",
          method: "node_getContract",
          params: [TESTNET_ASSERTED_TOKEN_ADDRESS],
          id: 1,
        }),
      })
      const body = (await response.json()) as {
        result?: { currentContractClassId?: string }
        error?: { message?: string }
      }
      if (!body.result?.currentContractClassId) {
        throw new Error(
          `node_getContract returned no class id: ${JSON.stringify(body.error ?? body)}`,
        )
      }
      expect(body.result.currentContractClassId).toBe(EXPECTED_CLASS_ID)
    },
    30_000,
  )
})
