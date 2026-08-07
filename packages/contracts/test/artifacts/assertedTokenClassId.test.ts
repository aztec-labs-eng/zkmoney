/**
 * OxideToken class-id drift sentinel.
 *
 * Pinned to the LOCAL-build class id of `vendor/oxide`'s oxide_token_contract at
 * the pinned commit (`78028604`), compiled with the same
 * `--inliner-aggressiveness 0` flag oxide's cd-dev pipeline uses. That commit
 * renamed the lazy-deposit surface (`store_unclaimed_deposit` -> `store_deposit`,
 * `enumerate_spendable_notes` -> `enumerate_owned_notes`), so the class id moved.
 *
 * `VERIFY_ONCHAIN_CLASS_ID=1` checks the local build against the live instance
 * running it. That is the **dev** manifest's `v5.current.l2Token`, not staging's:
 * dev deployed `6cdb8d58` — two commits back, byte-identical here since the
 * intervening commits touch only the resolver circuit — while staging is still on
 * the previous cut (`aff68f33`). Both live on the same v5 testnet rollup, so one
 * node URL serves either instance.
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

const EXPECTED_CLASS_ID = "0x2538757aae83058d73a54e9906efbccd8d59057f4bb41ee2eeb1b5560692c778"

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
