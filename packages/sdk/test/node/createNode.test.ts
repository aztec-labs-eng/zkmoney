import { afterEach, describe, expect, it, vi } from "vitest"
import { AZTEC_API_KEY_HEADER } from "@obsidion/core/constants"
import { createNode } from "../../src/node/createNode.js"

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
})
