/**
 * AssertedToken class-id drift sentinel.
 *
 * Pinned to
 *   `0x1c3e522046090c815e5114654b8b4292fd3becf721cd5c978b7b3ac988a705c9`
 * — the LOCAL-build class id of `vendor/oxide`'s asserted_token_contract at the
 * pinned commit (`d860a516`, oxide `main`), compiled with the same
 * `--inliner-aggressiveness 0` flag oxide's cd-dev pipeline uses. It matches the
 * on-chain instance at `TESTNET_ASSERTED_TOKEN_ADDRESS` (oxide's `v4.current`
 * deployment, same gitSha), so `VERIFY_ONCHAIN_CLASS_ID=1` passes: the artifact
 * the wallet bundles registers against the live class id.
 *
 * Re-pin per oxide deployment roll:
 * 1. Bump `vendor/oxide` to the new deploy commit.
 * 2. Run `pnpm build-contracts -c asserted_token_contract`.
 * 3. Run with `VERIFY_ONCHAIN_CLASS_ID=1` to confirm local-build == on-chain.
 * 4. Update `EXPECTED_CLASS_ID` + `TESTNET_ASSERTED_TOKEN_ADDRESS` to the new
 *    deploy. If they diverge with no pending redeploy, investigate (toolchain
 *    drift or a genuine source-level change).
 */

import { describe, expect, it } from "vitest"
import { getContractClassFromArtifact } from "@aztec/stdlib/contract"

import { DEFAULT_CONTRACTS } from "@obsidion/core/constants"
import { getHardcodedArtifact } from "../../src/services/utils.js"

const EXPECTED_CLASS_ID =
  "0x1c3e522046090c815e5114654b8b4292fd3becf721cd5c978b7b3ac988a705c9"

const TESTNET_NODE_URL = "https://v4.testnet.rpc.aztec-labs.com"
const TESTNET_ASSERTED_TOKEN_ADDRESS =
  "0x1e3946ea94b923f81e234eae1f8428873771588422e4f1002e6cea39162a04db"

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
