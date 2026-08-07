/**
 * OxideToken class-id drift sentinel.
 *
 * Pinned to the LOCAL-build class id of `vendor/oxide`'s oxide_token_contract at
 * the pinned commit (`5e839cdb`), compiled with the same
 * `--inliner-aggressiveness 0` flag oxide's cd-dev pipeline uses. That pin's token
 * changes (backward spent-deposit pruning in oxide #426, registry-gated deposits
 * in #427, k1 constant renames) moved the class id off the previous cut's.
 *
 * `VERIFY_ONCHAIN_CLASS_ID=1` checks the local build against the live instance
 * running it. No deployment runs this cut yet — staging's `v5.current.l2Token` is
 * still the `78028604` cut, so the on-chain leg fails until oxide rolls a
 * deployment from `5e839cdb` and `LIVE_ASSERTED_TOKEN_ADDRESS` is repointed at it.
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

const EXPECTED_CLASS_ID = "0x2dab35fe062ac12451b668acdab9e9d5d6399ba2242167b99620b3f3581132e8"

const TESTNET_NODE_URL = "https://v5.testnet.rpc.aztec-labs.com"
const LIVE_ASSERTED_TOKEN_ADDRESS =
  "0x147b2eb969c65c4c6abfea7f039116dd926571449e5ea3da8cb4dc43ce4695ab"

const verifyOnChain = process.env.VERIFY_ONCHAIN_CLASS_ID === "1"

describe("OxideToken class id", () => {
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
          params: [LIVE_ASSERTED_TOKEN_ADDRESS],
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
