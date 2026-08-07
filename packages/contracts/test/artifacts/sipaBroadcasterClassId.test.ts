/**
 * SIPABroadcaster class-id drift sentinel.
 *
 * Pinned to the LOCAL-build class id of `vendor/oxide`'s
 * sipa_broadcaster_contract at the pinned commit (`5e839cdb`), compiled with the
 * same `--inliner-aggressiveness 0` flag oxide's deploy pipeline uses. The
 * contract source is unchanged at this pin (its oxide_lib dependency only
 * renamed constants), so the class id carried over.
 *
 * `LIVE_SIPA_BROADCASTER_ADDRESS` is the **dev** manifest's
 * `v5.current.l2SipaBroadcaster` (deployed from `6cdb8d58`) — the deployment
 * running the pinned bytecode; staging is still on the previous cut
 * (`aff68f33`). `VERIFY_ONCHAIN_CLASS_ID=1` checks local-build == on-chain.
 *
 * Re-pin per oxide deployment roll:
 * 1. Bump `vendor/oxide` to the new deploy commit.
 * 2. Run `pnpm build-contracts -c sipa_broadcaster_contract`.
 * 3. Run with `VERIFY_ONCHAIN_CLASS_ID=1` to confirm local-build == on-chain.
 * 4. `EXPECTED_CLASS_ID` follows the local build; `LIVE_SIPA_BROADCASTER_ADDRESS`
 *    follows whichever live deployment runs it — repoint it at staging once
 *    staging rolls. If the two diverge with no pending redeploy, investigate
 *    (toolchain drift or a genuine source-level change).
 */

import { describe, expect, it } from "vitest"
import { getContractClassFromArtifact } from "@aztec/stdlib/contract"

import { getSipaBroadcasterArtifact } from "../../src/services/utils.js"

const EXPECTED_CLASS_ID = "0x19e7d16032acffd98f8158529b9a1362f8447ee17f6e516ce8456b4b8638e274"

const TESTNET_NODE_URL = "https://v5.testnet.rpc.aztec-labs.com"
const LIVE_SIPA_BROADCASTER_ADDRESS =
  "0x2ca91cf682eab14eba22294c97e935ce2f84889997f35b1c4bd8f2c1a3d99fea"

const verifyOnChain = process.env.VERIFY_ONCHAIN_CLASS_ID === "1"

describe("SIPABroadcaster class id", () => {
  it("matches the pinned class id (drift sentinel)", async () => {
    const artifact = await getSipaBroadcasterArtifact()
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
          params: [LIVE_SIPA_BROADCASTER_ADDRESS],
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
