/**
 * OxideToken class-id drift sentinel.
 *
 * Pinned to the LOCAL-build class id of `vendor/oxide`'s oxide_token_contract at
 * the pinned commit (`f5ddda36`), compiled with the same
 * `--inliner-aggressiveness 0` flag oxide's cd-dev pipeline uses. At this cut
 * `transfer` carries the `meta` passthrough and the `Transfer` event is delivered
 * unconstrained.
 *
 * `VERIFY_ONCHAIN_CLASS_ID=1` checks the local build against the live instance
 * running it: staging's `v5.current.l2Token`, deployed from this pin, so local build
 * and deployed bytecode agree.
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

import { AZTEC_API_KEY_HEADER, AZTEC_NODE_API_KEY, DEFAULT_CONTRACTS } from "@obsidion/core/constants"
import { getHardcodedArtifact } from "../../src/services/utils.js"

const EXPECTED_CLASS_ID = "0x1880067b74c4ef688c9e9f568569a2860471d837417f28a9d3c2240ef61dbb21"

const TESTNET_NODE_URL = "https://v5.testnet.rpc.aztec-labs.com"
const LIVE_ASSERTED_TOKEN_ADDRESS =
  "0x250e194fe8cb61c520f021195cfe2bc4d52bfe78130050d9c70d3ea3fa6fd50c"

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
        headers: {
          "Content-Type": "application/json",
          ...(AZTEC_NODE_API_KEY ? { [AZTEC_API_KEY_HEADER]: AZTEC_NODE_API_KEY } : {}),
        },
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
