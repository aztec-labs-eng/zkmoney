import { SessionRefusedError } from "@obsidion/front-core"
import { describe, expect, it, vi } from "vitest"
import { guardNode } from "../src/platform/guardedNode"

describe("guardNode", () => {
  function node() {
    return {
      sent: [] as unknown[],
      async sendTx(tx: unknown) {
        this.sent.push(tx)
      },
      async getTxReceipt(hash: string) {
        return { hash, status: "pending" }
      },
      async getBlockNumber() {
        return 7
      },
    }
  }

  it("passes every call through while the session is admitted", async () => {
    const inner = node()
    const guarded = guardNode(inner, () => false)
    await guarded.sendTx("tx-1")
    expect(inner.sent).toEqual(["tx-1"])
    await expect(guarded.getTxReceipt("0xab")).resolves.toEqual({ hash: "0xab", status: "pending" })
    await expect(guarded.getBlockNumber()).resolves.toBe(7)
  })

  it("rejects sendTx once refused, whatever helper called it, while reads still pass", async () => {
    const inner = node()
    let refused = false
    const guarded = guardNode(inner, () => refused)
    // An sdk-style helper that only holds the node reference.
    const helper = { send: (n: Pick<typeof inner, "sendTx">) => n.sendTx("tx-2") }
    refused = true
    await expect(helper.send(guarded)).rejects.toBeInstanceOf(SessionRefusedError)
    expect(inner.sent).toEqual([])
    await expect(guarded.getBlockNumber()).resolves.toBe(7)
  })

  it("keeps the node as `this` for pass-through methods", async () => {
    const inner = node()
    const spy = vi.spyOn(inner, "getBlockNumber")
    const guarded = guardNode(inner, () => false)
    const detached = guarded.getBlockNumber
    await expect(detached()).resolves.toBe(7)
    expect(spy).toHaveBeenCalledTimes(1)
  })
})
