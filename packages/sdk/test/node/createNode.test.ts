import { afterEach, describe, expect, it, vi } from "vitest"
import { AztecAddress } from "@aztec-labs/stdlib/aztec-address"
import { BlockHash } from "@aztec-labs/stdlib/block"
import { BlockNumber } from "@aztec-labs/foundation/branded-types"
import { Fr } from "@aztec-labs/foundation/curves/bn254"
import { AZTEC_API_KEY_HEADER } from "@obsidion/core/constants"
import { createNode } from "../../src/node/createNode.js"

/** A node whose `getContract` answers are counted; the first `failures` of them fail. */
function countingNode(failures = 0) {
  const asked: unknown[][] = []
  vi.stubGlobal(
    "fetch",
    vi.fn(async (_url: string, init: { body: string }) => {
      const calls = JSON.parse(init.body) as { id: number; method: string; params: unknown[] }[]
      return Response.json(
        calls.map(({ id, method, params }) => {
          if (method === "aztec_getContract") asked.push(params)
          return asked.length <= failures
            ? { jsonrpc: "2.0", id, error: { code: -32000, message: "unavailable" } }
            : { jsonrpc: "2.0", id, result: null }
        }),
      )
    }),
  )
  return { node: createNode("http://node.test"), asked }
}

afterEach(() => {
  vi.useRealTimers()
  vi.unstubAllGlobals()
})

describe("createNode", () => {
  it.each([["secret-key"], [undefined]])("retries a 5xx with API key %s", async (apiKey) => {
    const keys: (string | undefined)[] = []
    vi.stubGlobal(
      "fetch",
      vi.fn(async (_url: string, init: { body: string; headers: Record<string, string> }) => {
        keys.push(init.headers[AZTEC_API_KEY_HEADER])
        if (keys.length === 1) return new Response("unavailable", { status: 503 })
        const calls = JSON.parse(init.body) as { id: number }[]
        return Response.json(calls.map(({ id }) => ({ jsonrpc: "2.0", id, result: 7 })))
      }),
    )

    // Backoff waits are timers; fake them so the retry does not sleep for real.
    vi.useFakeTimers({ toFake: ["setTimeout"] })
    const block = createNode("http://node.test", apiKey).getBlockNumber()
    await vi.advanceTimersByTimeAsync(10_000)

    expect(await block).toBe(7)
    expect(keys).toEqual([apiKey, apiKey])
  })

  it("asks once for a contract at a block named by its hash, and each time otherwise", async () => {
    const { node, asked } = countingNode()
    const contract = AztecAddress.fromNumberUnsafe(7)
    const anchor = { number: BlockNumber(30), hash: new BlockHash(new Fr(30)) }
    await Promise.all([node.getContract(contract, anchor), node.getContract(contract, anchor)])
    await node.getContract(contract, anchor.hash)
    expect(asked).toHaveLength(1)

    await node.getContract(contract, BlockNumber(30))
    await node.getContract(contract, BlockNumber(30))
    expect(asked).toHaveLength(3)
  })

  it("asks again for a contract whose read at a block's hash failed", async () => {
    const { node, asked } = countingNode(1)
    const contract = AztecAddress.fromNumberUnsafe(7)
    const anchor = new BlockHash(new Fr(30))
    await expect(node.getContract(contract, anchor)).rejects.toThrow()
    expect(await node.getContract(contract, anchor)).toBeUndefined()
    expect(asked).toHaveLength(2)
  })
})
