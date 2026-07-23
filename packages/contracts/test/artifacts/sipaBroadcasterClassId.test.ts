/**
 * SIPABroadcaster class-id drift sentinel.
 *
 * Pinned to the LOCAL-build class id of `vendor/oxide`'s
 * sipa_broadcaster_contract at the pinned commit (`a129466`, oxide `v4` tip;
 * contract sources identical to the `c92f24e` mainnet prod cut), compiled with
 * the same `--inliner-aggressiveness 0` flag oxide's deploy pipeline uses. It
 * matches the on-chain instance at `TESTNET_SIPA_BROADCASTER_ADDRESS` (oxide's
 * `v4.current.l2SipaBroadcaster`, deployed from ancestor `3e22bc8` with
 * identical contract sources), so
 * `VERIFY_ONCHAIN_CLASS_ID=1` passes: the artifact the wallet bundles registers
 * against the live class id and the PXE can decode the resolver's broadcast
 * SIPA notes.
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

const EXPECTED_CLASS_ID = "0x008314d442997f72190a02231cf949b4e20c0b55832bca920339076dddbafd0f"

const TESTNET_NODE_URL = "https://v4.testnet.rpc.aztec-labs.com"
const TESTNET_SIPA_BROADCASTER_ADDRESS =
  "0x0998110b435e28f9c8358a94f5edc35f7e57175a6e3b478f0120100df4fa9365"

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
