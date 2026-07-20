/**
 * OxideToken class-id drift sentinel.
 *
 * Pinned to the LOCAL-build class id of `vendor/oxide`'s oxide_token_contract
 * at the pinned commit (`34db3667`, oxide `v5.0.1` cut), compiled with the same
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

const EXPECTED_CLASS_ID =
  "0x043b596d471a13fe8d9884dc8deb93a3ee2e6498c4b9c2bb5a84e933854c9b09"

const TESTNET_NODE_URL = "https://v5.testnet.rpc.aztec-labs.com"
const TESTNET_ASSERTED_TOKEN_ADDRESS =
  "0x0ff76ee3a81aa17ce2fd1fbdfa2f7e7fa2966d234dac5db5e9857291b87f274d"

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
