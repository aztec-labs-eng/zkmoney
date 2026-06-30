/**
 * AssertedToken class-id drift sentinel.
 *
 * Currently pinned to
 *   `0x2ab4b132a4c89ec2566a4c0e120329645d0721332c1058bcd6dc1faed34ef74a`
 * matching the LOCAL-build class id (`vendor/oxide` at commit `8df683a`,
 * oxide main — the lazy-claim refactor changed the class id). The on-chain
 * instance at
 * `TESTNET_ASSERTED_TOKEN_ADDRESS = 0x0c633683...` is oxide's `v4.current`
 * deployment (gitSha `6f6eb28b`), which still carries the prior class id
 * `0x160e213d...` — local build and on-chain DIVERGE until the next oxide
 * deployment lands. Until then `VERIFY_ONCHAIN_CLASS_ID=1` is expected to
 * fail; re-pin `TESTNET_ASSERTED_TOKEN_ADDRESS` and re-run it once the new
 * deployment is published.
 *
 * Next-bump procedure (see git log for the full history of
 * divergence-and-realignment events):
 * 1. Bump `vendor/oxide` submodule pointer to the new oxide commit.
 * 2. Run `pnpm build-contracts -c asserted_token_contract`.
 * 3. Run with `VERIFY_ONCHAIN_CLASS_ID=1` to confirm the local-build
 *    class id matches the on-chain instance.
 * 4. Update `EXPECTED_CLASS_ID` + `TESTNET_ASSERTED_TOKEN_ADDRESS` if
 *    the new deploy changed either. If local and on-chain diverge with
 *    no pending redeploy, investigate (toolchain drift or genuine
 *    source-level change).
 */

import { describe, expect, it } from "vitest"
import { getContractClassFromArtifact } from "@aztec/stdlib/contract"

import { DEFAULT_CONTRACTS } from "@obsidion/core/constants"
import { getHardcodedArtifact } from "../../src/services/utils.js"

const EXPECTED_CLASS_ID =
  "0x2ab4b132a4c89ec2566a4c0e120329645d0721332c1058bcd6dc1faed34ef74a"

const TESTNET_NODE_URL = "https://v4.testnet.rpc.aztec-labs.com"
const TESTNET_ASSERTED_TOKEN_ADDRESS =
  "0x0c633683d7c5fa6559f0f57839ddc2976dc9d0fa5ffa2329a9a9905f820e7517"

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
