/**
 * AssertedToken class-id drift sentinel.
 *
 * Currently pinned to
 *   `0x160e213d31f66f66a0cb1233857c57734d9e5563d8e527ba155cc84dc742eb14`
 * matching the LOCAL-build class id (`vendor/oxide` at commit
 * `ade5dbd` "Update to 4.3.0 stable"). Targets the on-chain instance at
 * `TESTNET_ASSERTED_TOKEN_ADDRESS = 0x0c633683...` from oxide's
 * `v4.current` deployment (gitSha `6f6eb28b`, manifest at
 * `https://d1162cdsa8f9md.cloudfront.net/dev.json`). Run with
 * `VERIFY_ONCHAIN_CLASS_ID=1` before kicking off testnet smoke after any
 * oxide redeploy — parity here is the signal that the v4 enclave's bridge
 * context still matches our locally-compiled artifact.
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

// v5 (oxide 21b3620 @ aztec 20260701, with the wallet's note_handler patch).
// MUST match the class id oxide deploys on-chain for v5; re-pin if oxide ships
// a different v5 token build.
const EXPECTED_CLASS_ID =
  "0x24e3ec7c336f21834049f1ec4291036fe716164d4190976b8dfed62d50ef6d36"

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
