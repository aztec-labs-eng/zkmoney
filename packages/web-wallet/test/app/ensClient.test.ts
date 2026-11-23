// @vitest-environment node
/** The page's ENS client: present only on a chain with an ENS registry. */
import { afterEach, describe, expect, it, vi } from "vitest"
import type { PublicClient } from "viem"
import { createPageChain } from "../../src/app/pageChain"
import { resolveBootConfig, type OhttpConfig } from "../../src/config/env"
import { serve, testnetProfile } from "../fixtures/sandboxProfile"
import { sandboxConfig } from "../support/seedBootConfig"
import { testChain } from "../support/query"

type CcipRequest = Exclude<PublicClient["ccipRead"], false | undefined>["request"]

describe("ensClient", () => {
  afterEach(() => vi.unstubAllGlobals())

  it("is null on a local chain", async () => {
    expect(createPageChain(await sandboxConfig(), testChain()).ensClient()).toBeNull()
  })

  it("is a client of the configured chain on Sepolia", async () => {
    const client = createPageChain(
      await sepoliaConfig(),
      testChain(),
    ).ensClient() as unknown as PublicClient | null
    expect(client?.chain?.id).toBe(11155111)
  })

  it("sends its CCIP-read gateway request over OHTTP", async () => {
    const direct: string[] = []
    vi.stubGlobal("fetch", async (input: RequestInfo | URL) => {
      direct.push(String(input))
      return new Response("direct", { status: 500 })
    })
    const relayed: string[] = []
    const ohttpFetch: typeof fetch = async (input, init) => {
      relayed.push(new Request(input, init).url)
      return Response.json({ data: "0x2a" })
    }
    const config = { ...(await sepoliaConfig()), ohttp: {} as OhttpConfig, ohttpFetch }
    const { ccipRead } = createPageChain(config, testChain()).ensClient() as unknown as {
      ccipRead: { request: NonNullable<CcipRequest> }
    }

    const answer = await ccipRead.request({
      data: "0x12",
      sender: "0x0000000000000000000000000000000000000001",
      urls: ["https://gateway.test/{sender}"],
    })

    expect(answer).toBe("0x2a")
    expect(relayed).toEqual(["https://gateway.test/0x0000000000000000000000000000000000000001"])
    expect(direct).toEqual([])
  })
})

async function sepoliaConfig() {
  const { config } = await resolveBootConfig({
    env: {
      VITE_NETWORK: "testnet",
      VITE_CONFIG_PROFILE_URL: "https://cdn.zk.money/profiles/v5/current.json",
      VITE_CONFIG_EXPECTED_PROFILE_ID: "staging-v5",
    },
    fetchImpl: serve(testnetProfile()),
  })
  return config
}
