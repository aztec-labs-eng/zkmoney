import { HttpRequestError } from "viem"
import { describe, expect, it } from "vitest"
import { hostCcipRequest, hostNodeClient } from "../src/network"
import { urlOf } from "./support"

function recordingNetwork(answer: (url: string, init?: RequestInit) => Response) {
  const calls: { url: string; init?: RequestInit }[] = []
  return {
    calls,
    network: {
      fetch: async (input: RequestInfo | URL, init?: RequestInit) => {
        calls.push({ url: urlOf(input), init })
        return answer(urlOf(input), init)
      },
    },
  }
}

describe("host transports", () => {
  it("sends the node's JSON-RPC through the host fetch with the API key", async () => {
    const { calls, network } = recordingNetwork((_url, init) => {
      const batch = JSON.parse(String(init!.body)) as { id: number }[]
      const results = batch.map(({ id }) => ({ jsonrpc: "2.0", id, result: 42 }))
      return new Response(JSON.stringify(results), {
        headers: { "content-type": "application/json" },
      })
    })
    const node = hostNodeClient(network, "https://node.example", "secret")
    expect(await node.getBlockNumber()).toBe(42)
    expect(calls).toHaveLength(1)
    expect(calls[0]!.url).toBe("https://node.example")
    expect(new Headers(calls[0]!.init!.headers).get("x-api-key")).toBe("secret")
  })

  it("resolves a CCIP read through the host fetch and keeps the gateway's status on a refusal", async () => {
    const { calls, network } = recordingNetwork((url) =>
      url.includes("refuse")
        ? new Response("{}", { status: 409 })
        : new Response(JSON.stringify({ data: "0xbeef" }), {
            headers: { "content-type": "application/json" },
          }),
    )
    const request = hostCcipRequest(network)
    const sender = "0x00000000000000000000000000000000000000Aa" as const
    expect(
      await request({ data: "0x01", sender, urls: ["https://gw.example/{sender}/{data}"] }),
    ).toBe("0xbeef")
    expect(calls[0]!.url).toBe(`https://gw.example/${sender.toLowerCase()}/0x01`)
    const refusal = await request({ data: "0x01", sender, urls: ["https://refuse.example"] }).catch(
      (e: unknown) => e,
    )
    expect(refusal).toBeInstanceOf(HttpRequestError)
    expect((refusal as HttpRequestError).status).toBe(409)
  })
})
