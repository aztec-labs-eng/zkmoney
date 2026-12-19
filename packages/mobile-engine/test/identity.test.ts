import { EthAddress } from "@aztec-labs/foundation/eth-address"
import {
  L1IdentityUnavailableError,
  PortalIdentityMismatchError,
  type NodeIdentityInfo,
} from "@obsidion/front-core/headless"
import { describe, expect, it } from "vitest"
import { checkedIdentity } from "../src/app/identity"

const L1 = {
  l1ChainId: 31337,
  rollupVersion: "1685378643",
  rollupAddress: "0x" + "ab".repeat(20),
  inboxAddress: "0x" + "cd".repeat(20),
}
const expectations = { l1ChainId: L1.l1ChainId, profileRollupVersion: L1.rollupVersion }

const nodeInfo = (over: Partial<NodeIdentityInfo> = {}): NodeIdentityInfo => ({
  l1ChainId: L1.l1ChainId,
  rollupVersion: Number(L1.rollupVersion),
  l1ContractAddresses: {
    rollupAddress: EthAddress.fromString(L1.rollupAddress),
    inboxAddress: EthAddress.fromString(L1.inboxAddress),
  },
  ...over,
})
const read = <T>(value: T): PromiseSettledResult<T> => ({ status: "fulfilled", value })
const failed = (reason: unknown): PromiseSettledResult<never> => ({ status: "rejected", reason })
const noIdentity = new L1IdentityUnavailableError({ call: "ROLLUP", cause: new Error("down") })

describe("the page's identity check", () => {
  it("boots on the node's identity when L1 gives none, and says so", () => {
    expect(checkedIdentity(failed(noIdentity), read(nodeInfo()), expectations)).toEqual({
      identity: L1,
      unverified: noIdentity,
    })
  })

  it.each([
    ["a node on another rollup", read(L1), read(nodeInfo({ rollupVersion: 7 })), expectations],
    [
      "an L1 RPC on another chain",
      failed(
        new PortalIdentityMismatchError({ field: "l1RpcChainId", expected: L1.l1ChainId, got: 1 }),
      ),
      read(nodeInfo()),
      expectations,
    ],
    [
      "a profile for another rollup version",
      read(L1),
      read(nodeInfo()),
      { ...expectations, profileRollupVersion: "7" },
    ],
  ])("refuses %s as a wrong setting", (_, l1, node, expect_) => {
    expect(() => checkedIdentity(l1, node, expect_)).toThrowError(
      expect.objectContaining({ code: "config.invalid" }),
    )
  })

  it("keeps the node's mismatch, with its field and values, as the cause", () => {
    expect(() =>
      checkedIdentity(read(L1), read(nodeInfo({ rollupVersion: 7 })), expectations),
    ).toThrowError(
      expect.objectContaining({
        code: "config.invalid",
        cause: expect.objectContaining({
          code: "node.identityMismatch",
          data: { field: "rollupVersion", expected: L1.rollupVersion, got: "7" },
        }),
      }),
    )
  })

  it("leaves a node that did not answer as the failure it was", () => {
    const unreachable = new Error("fetch failed")
    expect(() => checkedIdentity(read(L1), failed(unreachable), expectations)).toThrow(unreachable)
  })
})
