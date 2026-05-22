/**
 * AssertedToken class-id drift sentinel.
 *
 * Currently pinned to
 *   `0x160e213d31f66f66a0cb1233857c57734d9e5563d8e527ba155cc84dc742eb14`
 * matching both the LOCAL-build class id (`vendor/oxide` at commit
 * `ade5dbd` "Update to 4.3.0 stable") AND the on-chain instance at
 * `TESTNET_ASSERTED_TOKEN_ADDRESS = 0x20c45df3...` from oxide's
 * `dev-2026.05.22-26292240882` redeploy. Run with
 * `VERIFY_ONCHAIN_CLASS_ID=1` before kicking off testnet smoke after any
 * oxide redeploy.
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
  "0x160e213d31f66f66a0cb1233857c57734d9e5563d8e527ba155cc84dc742eb14"

const TESTNET_NODE_URL = "https://rpc.testnet.aztec-labs.com"
const TESTNET_ASSERTED_TOKEN_ADDRESS =
  "0x20c45df36f52f3446acf98ad2321483441a544ba93d5ad9ed838b148c6e95523"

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
