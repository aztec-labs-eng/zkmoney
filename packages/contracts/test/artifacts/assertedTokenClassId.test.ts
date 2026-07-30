/**
 * OxideToken class-id drift sentinel.
 *
 * Pinned to the LOCAL-build class id of `vendor/oxide`'s oxide_token_contract
 * at the pinned commit (`aff68f33`, oxide's v5.1.0 staging deploy cut with
 * delegated `#[authorize_once]` operations), compiled with the same
 * `--inliner-aggressiveness 0` flag oxide's cd-dev pipeline uses.
 * `VERIFY_ONCHAIN_CLASS_ID=1` checks it against the live instance at
 * `TESTNET_ASSERTED_TOKEN_ADDRESS`.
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

const EXPECTED_CLASS_ID = "0x1e45039fec7f21afc54e7ecbed75f50c0312912bbe357f6c196145dce376b739"

const TESTNET_NODE_URL = "https://v5.testnet.rpc.aztec-labs.com"
const TESTNET_ASSERTED_TOKEN_ADDRESS =
  "0x157376d72ae829351733920d2ee282a5c95083afcef8d1ddc988fb74e5e379b4"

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
