/**
 * SIPABroadcaster class-id drift sentinel.
 *
 * Pinned to the LOCAL-build class id of `vendor/oxide`'s
 * sipa_broadcaster_contract at the pinned commit (`aff68f33`, oxide `v5.1.0`
 * staging deploy cut), compiled with the same `--inliner-aggressiveness 0`
 * flag oxide's deploy pipeline uses. `TESTNET_SIPA_BROADCASTER_ADDRESS` is the staging
 * `v5.current.l2SipaBroadcaster` (deployed from the same commit), so
 * `VERIFY_ONCHAIN_CLASS_ID=1` checks local-build == on-chain.
 *
 * Re-pin per oxide deployment roll:
 * 1. Bump `vendor/oxide` to the new deploy commit.
 * 2. Run `pnpm build-contracts -c sipa_broadcaster_contract`.
 * 3. Run with `VERIFY_ONCHAIN_CLASS_ID=1` to confirm local-build == on-chain.
 * 4. Update `EXPECTED_CLASS_ID` + `TESTNET_SIPA_BROADCASTER_ADDRESS` only if
 *    the live deployment actually moved — an interface-identical pin advance
 *    leaves both as-is. If they diverge with no pending redeploy, investigate
 *    (toolchain drift or a genuine source-level change).
 */

import { describe, expect, it } from "vitest"
import { getContractClassFromArtifact } from "@aztec/stdlib/contract"

import { getSipaBroadcasterArtifact } from "../../src/services/utils.js"

const EXPECTED_CLASS_ID = "0x19e7d16032acffd98f8158529b9a1362f8447ee17f6e516ce8456b4b8638e274"

const TESTNET_NODE_URL = "https://v5.testnet.rpc.aztec-labs.com"
const TESTNET_SIPA_BROADCASTER_ADDRESS =
  "0x0d7ac62c213874643718ef7ccf02311397432ac5e9ee6efb99406296710f68b6"

const verifyOnChain = process.env.VERIFY_ONCHAIN_CLASS_ID === "1"

describe("SIPABroadcaster class id", () => {
  it("matches the pinned class id (drift sentinel)", async () => {
    const artifact = getSipaBroadcasterArtifact()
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
          params: [TESTNET_SIPA_BROADCASTER_ADDRESS],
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
