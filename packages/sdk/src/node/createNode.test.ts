import { afterEach, describe, expect, it, vi } from "vitest"
import { AZTEC_API_KEY_HEADER } from "@obsidion/core/constants"
import { createNode } from "./createNode.js"

afterEach(() => {
  vi.useRealTimers()
  vi.unstubAllGlobals()
})

describe("createNode", () => {
  it("retries a 5xx and sends the API key on every attempt", async () => {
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
    const block = createNode("http://node.test", "secret-key").getBlockNumber()
    await vi.advanceTimersByTimeAsync(10_000)

    expect(await block).toBe(7)
    expect(keys).toEqual(["secret-key", "secret-key"])
  })
})
