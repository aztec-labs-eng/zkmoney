import { describe, expect, it } from "vitest"
import { createNode } from "../../src/node/createNode.js"

/** A fetch that answers every JSON-RPC call in a batch with `result`, recording each request. */
function recordingFetch(result: unknown) {
  const requests: Request[] = []
  const fetchImpl: typeof fetch = async (input, init) => {
    const request = new Request(input, init)
    requests.push(request.clone())
    const calls = (await request.json()) as { id: number }[]
    return new Response(JSON.stringify(calls.map(({ id }) => ({ jsonrpc: "2.0", id, result }))), {
      headers: { "content-type": "application/json" },
    })
  }
  return { fetchImpl, requests }
}

describe("createNode", () => {
  it("sends every JSON-RPC call through fetchImpl, with the API key", async () => {
    const { fetchImpl, requests } = recordingFetch(42)
    const node = createNode("https://node.test/rpc", "k", undefined, { fetchImpl })

    expect(await node.getBlockNumber()).toBe(42)
    expect(requests).toHaveLength(1)
    const [request] = requests
    expect(request!.url).toBe("https://node.test/rpc")
    expect(request!.method).toBe("POST")
    expect(request!.headers.get("x-api-key")).toBe("k")
    expect(await request!.json()).toEqual([
      expect.objectContaining({ method: "aztec_getBlockNumber" }),
    ])
  })

  it("puts at most maxBatchSize calls in one request", async () => {
    const { fetchImpl, requests } = recordingFetch(42)
    const node = createNode("https://node.test/rpc", undefined, undefined, {
      fetchImpl,
      maxBatchSize: 1,
    })

    await Promise.all([node.getBlockNumber(), node.getChainId()])
    const batches = await Promise.all(requests.map((r) => r.json() as Promise<unknown[]>))
    expect(batches.map((b) => b.length)).toEqual([1, 1])
  })

  it("fails a call whose response is not JSON-RPC, without a second request", async () => {
    const requests: string[] = []
    const fetchImpl: typeof fetch = async (input) => {
      requests.push(String(input))
      return new Response("bad gateway", { status: 502 })
    }
    const node = createNode("https://node.test/rpc", undefined, undefined, { fetchImpl })

    await expect(node.getBlockNumber()).rejects.toThrow(/502/)
    expect(requests).toEqual(["https://node.test/rpc"])
  })
})
