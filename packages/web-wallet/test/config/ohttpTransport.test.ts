// @vitest-environment node
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { createPublicClient } from "viem"
import { createNode } from "@obsidion/sdk"
import {
  ccipRead,
  l1Transport,
  nodeOptions,
  withOhttpFetch,
  type WebWalletConfig,
} from "../../src/config/env"

/** Answers each JSON-RPC call in a batch: block 42, hex for an L1 node, a number for an Aztec one. */
async function answer(request: Request) {
  const body = (await request.json()) as { id: number } | { id: number }[]
  const result = request.url.startsWith("https://l1.") ? "0x2a" : 42
  const reply = (call: { id: number }) => ({ jsonrpc: "2.0", id: call.id, result })
  return Response.json(Array.isArray(body) ? body.map(reply) : reply(body))
}

/** Stands in for the page's OHTTP fetch. */
function recordingFetch() {
  const urls: string[] = []
  const fetchImpl: typeof fetch = async (input, init) => {
    const request = new Request(input, init)
    urls.push(request.url)
    return answer(request)
  }
  return { fetchImpl, urls }
}

const endpoint = (isDefault: boolean) => ({ source: isDefault ? "default" : "settings", isDefault })

function config(defaults: boolean, ohttpFetch?: typeof fetch): WebWalletConfig {
  return {
    nodeUrl: "https://node.example/",
    nodeApiKey: "key",
    l1RpcUrl: "https://l1.example/",
    endpoints: {
      node: endpoint(defaults),
      sourceNode: endpoint(true),
      l1Rpc: endpoint(defaults),
      enclave: endpoint(true),
    },
    ...(ohttpFetch ? { ohttpFetch } : {}),
  } as WebWalletConfig
}

describe("the page's OHTTP fetch", () => {
  const direct: string[] = []
  beforeEach(() => {
    direct.length = 0
    vi.stubGlobal("fetch", async (input: RequestInfo | URL, init?: RequestInit) => {
      const request = new Request(input, init)
      direct.push(request.url)
      return answer(request)
    })
  })
  afterEach(() => vi.unstubAllGlobals())

  it("carries the default node and L1 RPC", async () => {
    const relay = recordingFetch()
    const page = config(true, relay.fetchImpl)

    await createPublicClient({ transport: l1Transport(page) }).getBlockNumber()
    await createNode(page.nodeUrl, nodeOptions(page)).getBlockNumber()

    expect(relay.urls).toEqual(["https://l1.example/", "https://node.example/"])
    expect(direct).toEqual([])
    expect(ccipRead(page)).toBeDefined()
  })

  it("leaves endpoints the user set in Settings direct", async () => {
    const relay = recordingFetch()
    const page = config(false, relay.fetchImpl)

    await createPublicClient({ transport: l1Transport(page) }).getBlockNumber()

    expect(nodeOptions(page)).toEqual({ apiKey: "key", fetchImpl: undefined })
    expect(relay.urls).toEqual([])
    expect(direct).toEqual(["https://l1.example/"])
  })

  it("is absent, and every request direct, when the build names no relay", async () => {
    const page = config(true)

    expect(withOhttpFetch(page)).toBe(page)
    expect(ccipRead(page)).toBeUndefined()
    await createPublicClient({ transport: l1Transport(page) }).getBlockNumber()
    expect(direct).toEqual(["https://l1.example/"])
  })

  it("is built from the build's relay config at boot", () => {
    const ohttp = {
      relayUrl: "https://relay.example/",
      gatewayOrigin: "https://gateway.example",
      keyConfigs: new Uint8Array(0),
    }
    expect(() => withOhttpFetch({ ...config(true), ohttp })).toThrow(
      expect.objectContaining({ code: "config.invalid" }),
    )
  })
})
