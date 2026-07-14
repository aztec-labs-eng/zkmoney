/**
 * SIPABroadcaster class-id drift sentinel.
 *
 * Pinned to the LOCAL-build class id of `vendor/oxide`'s
 * sipa_broadcaster_contract at the pinned commit (`d860a516`, oxide `main`),
 * compiled with the same `--inliner-aggressiveness 0` flag oxide's deploy
 * pipeline uses. It matches the on-chain instance at
 * `TESTNET_SIPA_BROADCASTER_ADDRESS` (oxide's `v4.current.l2SipaBroadcaster`,
 * same gitSha), so `VERIFY_ONCHAIN_CLASS_ID=1` passes: the artifact the wallet
 * bundles registers against the live class id and the PXE can decode the
 * resolver's broadcast SIPA notes.
 *
 * Re-pin per oxide deployment roll:
 * 1. Bump `vendor/oxide` to the new deploy commit.
 * 2. Run `pnpm build-contracts -c sipa_broadcaster_contract`.
 * 3. Run with `VERIFY_ONCHAIN_CLASS_ID=1` to confirm local-build == on-chain.
 * 4. Update `EXPECTED_CLASS_ID` + `TESTNET_SIPA_BROADCASTER_ADDRESS` to the
 *    new deploy. If they diverge with no pending redeploy, investigate
 *    (toolchain drift or a genuine source-level change).
 */

import { describe, expect, it } from "vitest"
import { getContractClassFromArtifact } from "@aztec/stdlib/contract"

import { getSipaBroadcasterArtifact } from "../../src/services/utils.js"

const EXPECTED_CLASS_ID = "0x008314d442997f72190a02231cf949b4e20c0b55832bca920339076dddbafd0f"

const TESTNET_NODE_URL = "https://v4.testnet.rpc.aztec-labs.com"
const TESTNET_SIPA_BROADCASTER_ADDRESS =
  "0x16f4b395dbf665f5695f1bbd662a77757b2c2d85100c0e703bf7210fef8eb6eb"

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
