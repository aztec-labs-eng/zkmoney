import { describe, expect, it, vi } from "vitest"

const BASE_USDC = "0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913"
const chain = (chainId: number, name: string) => ({
  chainId,
  name,
  etaMinutes: 7,
  rpcUrl: "https://rpc.example",
  in: [],
  out: [
    { symbol: "USDC", address: BASE_USDC },
    { symbol: "USDT", address: `0x${"07".repeat(20)}` },
  ],
})
const config = vi.hoisted(() => ({ bridge: undefined as object | undefined }))
vi.mock("../../../src/config/env", () => ({ getConfig: () => ({ bridge: config.bridge }) }))

const { acrossEscrowFactory, bridgeOutChains } = await import(
  "../../../src/features/withdraw/bridgeOut"
)

describe("bridgeOutChains", () => {
  it("offers nothing until the manifest or the profile names the escrow factory", () => {
    const across = { provider: "across", apiUrl: "https://a", chains: [chain(8453, "Base")] }
    config.bridge = across
    expect(bridgeOutChains({})).toEqual([])
    expect(bridgeOutChains({ acrossBridgeEscrowFactory: "0xfa" })).toHaveLength(1)
    config.bridge = { ...across, escrowFactory: "0xfb" }
    expect(bridgeOutChains({})).toHaveLength(1)
  })

  it("prefers the manifest's escrow factory to the profile's", () => {
    config.bridge = { provider: "across", apiUrl: "https://a", escrowFactory: "0xfb", chains: [] }
    expect(acrossEscrowFactory({ acrossBridgeEscrowFactory: "0xfa" })).toBe("0xfa")
    expect(acrossEscrowFactory({})).toBe("0xfb")
  })

  it("keeps the profile's tokens oxide's Across table delivers there, and drops chains it reaches none on", () => {
    config.bridge = {
      provider: "across",
      apiUrl: "https://a",
      chains: [chain(8453, "Base"), chain(424242, "Nowhere")],
    }
    const routes = bridgeOutChains({ acrossBridgeEscrowFactory: "0xfa" })
    expect(routes.map((r) => r.chain.name)).toEqual(["Base"])
    expect(routes[0]!.tokens.map((t) => t.symbol)).toEqual(["USDC", "USDT"])
  })

  it("offers no bridge-out for a provider oxide has no escrow for", () => {
    config.bridge = { provider: "lifi", apiUrl: "https://l", integrator: "z", chains: [] }
    expect(bridgeOutChains({ acrossBridgeEscrowFactory: "0xfa" })).toEqual([])
  })
})
