/** Where ether.fi's Optimism read goes: over the page's OHTTP fetch on a pinned build. */
import { afterEach, describe, expect, it, vi } from "vitest"
import { pad } from "viem"
import type { WebWalletConfig } from "../../../src/config/env"
import {
  ETHERFI_FACTORY,
  ETHERFI_FACTORY_ABI,
  PUBLIC_OPTIMISM_RPC_URL,
  etherfiOptimismClient,
} from "../../../src/features/withdraw/etherfiCheck"

const BUILD_RPC = "https://opt.example/v2/build-key"

/** An RPC that answers `true` to every call, recording each URL asked. */
function rpc() {
  const urls: string[] = []
  const fetchImpl: typeof fetch = async (input, init) => {
    const request = new Request(input, init)
    urls.push(request.url)
    const { id } = (await request.json()) as { id: number }
    return Response.json({ jsonrpc: "2.0", id, result: pad("0x1") })
  }
  return { fetchImpl, urls }
}

describe("etherfiOptimismClient", () => {
  afterEach(() => {
    vi.unstubAllEnvs()
    vi.unstubAllGlobals()
  })

  it.each([
    ["a pinned build asks the gateway's target over OHTTP", true, `${PUBLIC_OPTIMISM_RPC_URL}/`],
    ["a build with no pin asks the build's RPC direct", false, BUILD_RPC],
  ])("%s", async (_, pinned, url) => {
    vi.stubEnv("VITE_OPTIMISM_RPC_URL", BUILD_RPC)
    const relay = rpc()
    const direct = rpc()
    vi.stubGlobal("fetch", direct.fetchImpl)
    const config = (
      pinned ? { ohttp: { relayUrl: "https://relay.example/" }, ohttpFetch: relay.fetchImpl } : {}
    ) as WebWalletConfig

    const safe = await etherfiOptimismClient(config).readContract({
      address: ETHERFI_FACTORY,
      abi: ETHERFI_FACTORY_ABI,
      functionName: "isEtherFiSafe",
      args: [`0x${"dd".repeat(20)}`],
    })

    expect(safe).toBe(true)
    expect([relay.urls, direct.urls]).toEqual(pinned ? [[url], []] : [[], [url]])
  })
})
