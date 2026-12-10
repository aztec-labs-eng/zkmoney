import type { AztecNode } from "@aztec-labs/aztec.js/node"
import type { Tx } from "@aztec-labs/stdlib/tx"
import { describe, expect, it } from "vitest"
import { deferringNode } from "../src/deferredSubmit"

const inner = {
  getBlockNumber: async () => 7,
  sendTx: async () => {
    throw new Error("reached the network")
  },
} as unknown as AztecNode

describe("deferringNode", () => {
  it("holds the tx a send submits and passes every other call through", async () => {
    const { node, capture } = deferringNode(inner)
    const tx = { marker: 1 } as unknown as Tx
    const held = await capture(async () => {
      expect(await node.getBlockNumber()).toBe(7)
      try {
        await node.sendTx(tx)
      } catch (e) {
        throw new Error("wrapped by the wallet", { cause: e })
      }
    })
    expect(held).toBe(tx)
    await expect(node.sendTx(tx)).rejects.toThrow("reached the network")
  })

  it("rethrows a failure before the submit", async () => {
    const { capture } = deferringNode(inner)
    await expect(capture(async () => Promise.reject(new Error("proving failed")))).rejects.toThrow(
      "proving failed",
    )
  })
})
