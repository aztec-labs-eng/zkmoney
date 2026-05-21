/**
 * AssertedToken class-id drift sentinel.
 *
 * Currently pinned to
 *   `0x2e022d6ab16157210cbaf708d40504f08769367035a2b7b57074068c15e1c11a`
 * matching the on-chain `currentContractClassId` reported by the testnet
 * `assertedToken` instance at `TESTNET_ASSERTED_TOKEN_ADDRESS` (oxide tag
 * `dev-2026.05.21-26236772664`, commit `6f6cf248`). Run with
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
 *    the new deploy changed either. If local and on-chain diverge,
 *    investigate (toolchain drift or genuine source-level change) —
 *    do NOT pin to a local-only value, that defeats the sentinel.
 */

import { describe, expect, it } from "vitest"
import { getContractClassFromArtifact } from "@aztec/stdlib/contract"

import { DEFAULT_CONTRACTS } from "@obsidion/core/constants"
import { getHardcodedArtifact } from "../../src/services/utils.js"

const EXPECTED_CLASS_ID =
  "0x2e022d6ab16157210cbaf708d40504f08769367035a2b7b57074068c15e1c11a"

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
