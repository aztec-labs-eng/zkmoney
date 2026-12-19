import { EthAddress } from "@aztec-labs/foundation/eth-address"
import { afterEach, describe, expect, it, vi } from "vitest"

import {
  L1IdentityUnavailableError,
  PortalIdentityMismatchError,
  bootIdentity,
  profileRollupSkew,
  readNodeIdentity,
  type NodeIdentityInfo,
} from "../../src/core/nodeIdentity"

const ROLLUP = "0x" + "ab".repeat(20)
const INBOX = "0x" + "cd".repeat(20)
const OTHER = "0x" + "ee".repeat(20)

const expected = {
  l1ChainId: 11155111,
  rollupVersion: "1821665230",
  rollupAddress: ROLLUP,
  inboxAddress: INBOX,
}

const nodeInfo = (overrides: Partial<NodeIdentityInfo> = {}): NodeIdentityInfo => ({
  l1ChainId: 11155111,
  rollupVersion: 1821665230,
  l1ContractAddresses: {
    rollupAddress: EthAddress.fromString(ROLLUP),
    inboxAddress: EthAddress.fromString(INBOX),
  },
  ...overrides,
})

const read = <T>(value: T): PromiseSettledResult<T> => ({ status: "fulfilled", value })
const failed = (reason: unknown): PromiseSettledResult<never> => ({ status: "rejected", reason })
const noIdentity = new L1IdentityUnavailableError({ call: "ROLLUP", cause: new Error("down") })
const defaultNode = { l1ChainId: expected.l1ChainId, nodeIsDefault: true }
const customNode = { ...defaultNode, nodeIsDefault: false }

/** What `bootIdentity` throws. */
const refusal = (...args: Parameters<typeof bootIdentity>): unknown => {
  try {
    bootIdentity(...args)
  } catch (e) {
    return e
  }
  return undefined
}

describe("bootIdentity", () => {
  it("is L1's identity when the node agrees with it, whatever the case of its addresses", () => {
    const upper = {
      ...expected,
      rollupAddress: "0x" + "AB".repeat(20),
      inboxAddress: "0x" + "CD".repeat(20),
    }
    expect(bootIdentity(read(upper), read(nodeInfo()), customNode)).toEqual({ identity: upper })
  })

  it.each<[string, NodeIdentityInfo, string | number]>([
    ["l1ChainId", nodeInfo({ l1ChainId: 1 }), 1],
    ["rollupVersion", nodeInfo({ rollupVersion: 4127419662 }), "4127419662"],
    [
      "rollupAddress",
      nodeInfo({
        l1ContractAddresses: {
          rollupAddress: EthAddress.fromString(OTHER),
          inboxAddress: EthAddress.fromString(INBOX),
        },
      }),
      OTHER,
    ],
    [
      "inboxAddress",
      nodeInfo({
        l1ContractAddresses: {
          rollupAddress: EthAddress.fromString(ROLLUP),
          inboxAddress: EthAddress.fromString(OTHER),
        },
      }),
      OTHER,
    ],
  ])(
    "refuses a node that disagrees with L1 on %s, the default node included",
    (field, info, got) => {
      for (const expectations of [defaultNode, customNode]) {
        expect(refusal(read(expected), read(info), expectations)).toMatchObject({
          code: "node.identityMismatch",
          detail: expect.stringContaining(field),
          data: {
            field,
            got: String(got),
            expected: String(expected[field as keyof typeof expected]),
          },
        })
      }
    },
  )

  it("boots the default node on its own answers when L1 gives no identity", () => {
    expect(bootIdentity(failed(noIdentity), read(nodeInfo()), defaultNode)).toEqual({
      identity: expected,
      unverified: noIdentity,
    })
  })

  const bug = new Error("bug")
  it.each([
    ["a custom node when L1 gives no identity", noIdentity, nodeInfo(), customNode, noIdentity],
    [
      "a default node on another chain when L1 gives no identity",
      noIdentity,
      nodeInfo({ l1ChainId: 1 }),
      defaultNode,
      expect.objectContaining({
        code: "node.identityMismatch",
        data: { field: "l1ChainId", expected: String(expected.l1ChainId), got: "1" },
      }),
    ],
    ["an L1 read that failed some other way", bug, nodeInfo(), defaultNode, bug],
  ])("refuses %s", (_, reason, info, expectations, thrown) => {
    expect(refusal(failed(reason), read(info), expectations)).toEqual(thrown)
  })

  it("names a wrong-chain RPC before a node that did not answer, and that node before the rest", () => {
    const wrongChain = new PortalIdentityMismatchError({
      field: "l1RpcChainId",
      expected: expected.l1ChainId,
      got: 1,
    })
    const unreachable = new Error("node did not answer")
    expect(refusal(failed(wrongChain), failed(unreachable), defaultNode)).toBe(wrongChain)
    expect(refusal(failed(noIdentity), failed(unreachable), defaultNode)).toBe(unreachable)
    expect(refusal(read(expected), failed(unreachable), defaultNode)).toBe(unreachable)
  })
})

describe("readNodeIdentity", () => {
  afterEach(() => vi.useRealTimers())

  it("gives up on a node that never answers", async () => {
    vi.useFakeTimers()
    const outcome = readNodeIdentity({ getNodeInfo: () => new Promise(() => {}) }).then(
      () => "answered",
      (e: { code?: string }) => e.code,
    )
    await vi.advanceTimersByTimeAsync(29_000)
    await expect(Promise.race([outcome, Promise.resolve("waiting")])).resolves.toBe("waiting")
    await vi.advanceTimersByTimeAsync(1_000)
    await expect(outcome).resolves.toBe("timeout")
  })
})

describe("profileRollupSkew", () => {
  it("is undefined when the profile matches L1", () => {
    expect(profileRollupSkew("5", { rollupVersion: "5" })).toBeUndefined()
  })

  it("returns the pair when they differ", () => {
    expect(profileRollupSkew("4", { rollupVersion: "5" })).toEqual({ profile: "4", l1: "5" })
  })
})
