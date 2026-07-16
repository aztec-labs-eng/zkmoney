/**
 * OxideToken class-id drift sentinel.
 *
 * Pinned to
 *   `0x26d2d2ff2584e7ade707266aa6ac16f033c2cf54411273eb3462520b6e08455d`
 * — the LOCAL-build class id of `vendor/oxide`'s oxide_token_contract at the
 * pinned commit (`a129466`, oxide `v4` tip; contract sources identical to the
 * `c92f24e` mainnet prod cut), compiled with the same
 * `--inliner-aggressiveness 0` flag oxide's cd-dev pipeline uses. It matches
 * the on-chain instance at `TESTNET_ASSERTED_TOKEN_ADDRESS` (the STAGING
 * `v4.current` l2Token, deployed from ancestor `3e22bc8` with identical contract
 * sources), so `VERIFY_ONCHAIN_CLASS_ID=1` passes: the artifact the wallet
 * bundles registers against the live class id.
 *
 * Re-pin per oxide deployment roll:
 * 1. Bump `vendor/oxide` to the new deploy commit.
 * 2. Run `pnpm build-contracts -c oxide_token_contract`.
 * 3. Run with `VERIFY_ONCHAIN_CLASS_ID=1` to confirm local-build == on-chain.
 * 4. Update `EXPECTED_CLASS_ID` + `TESTNET_ASSERTED_TOKEN_ADDRESS` only if the
 *    live deployment actually moved — an interface-identical pin advance leaves
 *    both as-is. If they diverge with no pending redeploy, investigate
 *    (toolchain drift or a genuine source-level change).
 */

import { describe, expect, it } from "vitest"
import { getContractClassFromArtifact } from "@aztec/stdlib/contract"

import { DEFAULT_CONTRACTS } from "@obsidion/core/constants"
import { getHardcodedArtifact } from "../../src/services/utils.js"

const EXPECTED_CLASS_ID =
  "0x26d2d2ff2584e7ade707266aa6ac16f033c2cf54411273eb3462520b6e08455d"

const TESTNET_NODE_URL = "https://v4.testnet.rpc.aztec-labs.com"
const TESTNET_ASSERTED_TOKEN_ADDRESS =
  "0x0f0db43c8b9fa995006f843e1c10f525f37e1193dd229ade58d08913b7bf168d"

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
