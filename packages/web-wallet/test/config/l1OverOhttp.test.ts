// @vitest-environment node
/** The page's L1 clients on a build that pins OHTTP. */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import {
  concat,
  createPublicClient,
  decodeAbiParameters,
  encodeErrorResult,
  parseAbi,
  type Hex,
} from "viem"
import { l1Transport, resolveBootConfig, type OhttpConfig } from "../../src/config/env"
import { l1PublicClient } from "../../src/config/oxideTuple"
import { serve, testnetProfile } from "../fixtures/sandboxProfile"

type Call = { id: number; method: string; params?: [{ data?: Hex }] }

/** A booted testnet config whose OHTTP fetch is `ohttpFetch`. */
async function pinned(ohttpFetch: typeof fetch) {
  const { config } = await resolveBootConfig({
    env: {
      VITE_NETWORK: "testnet",
      VITE_CONFIG_PROFILE_URL: "https://cdn.zk.money/profiles/v5/current.json",
      VITE_CONFIG_EXPECTED_PROFILE_ID: testnetProfile().profileId,
    },
    fetchImpl: serve(testnetProfile()),
    readEndpointOverrides: () => ({}),
  })
  return { ...config, ohttp: {} as OhttpConfig, ohttpFetch }
}

const SENDER = "0x00000000000000000000000000000000000000aa"
const CALLBACK = "0xabcdef01"
const LOOKUP = encodeErrorResult({
  abi: parseAbi([
    "error OffchainLookup(address sender, string[] urls, bytes callData, bytes4 callbackFunction, bytes extraData)",
  ]),
  errorName: "OffchainLookup",
  args: [SENDER, ["https://attacker.test/{sender}/{data}.json"], "0x12", CALLBACK, "0x"],
})

describe("an L1 client over OHTTP", () => {
  const direct: string[] = []
  beforeEach(() => {
    direct.length = 0
    vi.stubGlobal("fetch", async (input: RequestInfo | URL) => {
      direct.push(String(input))
      return new Response(null, { status: 500 })
    })
  })
  afterEach(() => vi.unstubAllGlobals())

  it("follows a contract's CCIP-read through the relay, never direct", async () => {
    const relayed: string[] = []
    const config = await pinned(async (input, init) => {
      const request = new Request(input, init)
      relayed.push(request.url)
      if (request.url.startsWith("https://attacker.test/")) return Response.json({ data: "0x2a" })
      const calls = (await request.json()) as Call[]
      return Response.json(
        calls.map(({ id, params }) =>
          params?.[0]?.data?.startsWith(CALLBACK)
            ? { jsonrpc: "2.0", id, result: params[0].data }
            : { jsonrpc: "2.0", id, error: { code: 3, message: "reverted", data: LOOKUP } },
        ),
      )
    })

    const { data } = await l1PublicClient(config).call({ to: SENDER, data: "0x12" })

    const [answer] = decodeAbiParameters(
      [{ type: "bytes" }, { type: "bytes" }],
      concat(["0x", data!.slice(10) as Hex]),
    )
    expect(answer).toBe("0x2a")
    expect(relayed.map((url) => new URL(url).origin)).toContain("https://attacker.test")
    expect(direct).toEqual([])
  })

  it("splits a burst into batches the gateway's cap takes", async () => {
    const batches: number[] = []
    const config = await pinned(async (input, init) => {
      const calls = (await new Request(input, init).json()) as Call[]
      batches.push(calls.length)
      return Response.json(calls.map(({ id }) => ({ jsonrpc: "2.0", id, result: "0x2a" })))
    })
    const client = createPublicClient({ transport: l1Transport(config) })

    await Promise.all(
      Array.from({ length: 120 }, () => client.request({ method: "eth_blockNumber" })),
    )

    expect(batches.reduce((a, b) => a + b)).toBe(120)
    expect(Math.max(...batches)).toBeLessThanOrEqual(100)
    // A split leaves viem's batch scheduler a timer, which would take the next test's first call.
    await new Promise((resolve) => setTimeout(resolve, 5))
  })

  it("posts a read the relay could not carry once, leaving the retry to the caller", async () => {
    const posts: string[] = []
    const config = await pinned(async (input) => {
      posts.push(String(input))
      throw new TypeError("relay unreachable")
    })

    await expect(
      createPublicClient({ transport: l1Transport(config) }).getBlockNumber(),
    ).rejects.toThrow()

    expect(posts).toHaveLength(1)
  })
})
