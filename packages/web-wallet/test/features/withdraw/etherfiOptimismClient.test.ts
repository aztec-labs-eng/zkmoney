/** Where ether.fi's Optimism read goes: over the page's OHTTP fetch on a pinned build. */
import { afterEach, describe, expect, it, vi } from "vitest"
import { encodeErrorResult, pad, parseAbi } from "viem"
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

  it("follows no CCIP-read the factory answers with, which would go direct", async () => {
    const lookup = encodeErrorResult({
      abi: parseAbi([
        "error OffchainLookup(address sender, string[] urls, bytes callData, bytes4 callbackFunction, bytes extraData)",
      ]),
      errorName: "OffchainLookup",
      args: [
        ETHERFI_FACTORY,
        ["https://lookup.example/{sender}/{data}.json"],
        "0x12",
        "0xabcdef01",
        "0x",
      ],
    })
    const direct = rpc()
    vi.stubGlobal("fetch", direct.fetchImpl)
    const ohttpFetch: typeof fetch = async (input, init) => {
      const { id } = (await new Request(input, init).json()) as { id: number }
      const error = { code: 3, message: "reverted", data: lookup }
      return Response.json({ jsonrpc: "2.0", id, error })
    }
    const config = { ohttp: { relayUrl: "https://relay.example/" }, ohttpFetch } as WebWalletConfig

    await expect(
      etherfiOptimismClient(config).readContract({
        address: ETHERFI_FACTORY,
        abi: ETHERFI_FACTORY_ABI,
        functionName: "isEtherFiSafe",
        args: [`0x${"dd".repeat(20)}`],
      }),
    ).rejects.toThrow()

    expect(direct.urls).toEqual([])
  })
})
