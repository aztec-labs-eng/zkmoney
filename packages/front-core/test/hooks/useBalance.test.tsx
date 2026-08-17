import { describe, expect, it, vi } from "vitest"
import { renderHook } from "@testing-library/react"
import type { Asset } from "../../src/types/tokens"

const assetContext = vi.hoisted(() => ({ value: {} as Record<string, unknown> }))

vi.mock("src/contexts", () => ({
  useAssetContext: () => assetContext.value,
}))

const { useBalance } = await import("../../src/hooks/useBalance")

const asset = (over: Partial<Asset>): Asset => ({
  name: "BOLD",
  symbol: "BOLD",
  address: "0xaaa",
  decimals: 18,
  balance: 0,
  publicBalance: 0,
  privateBalance: 0,
  price: 1,
  change: 0,
  changeAmount: 0,
  logo: "bold.png",
  ...over,
})

/** Stands in for a TokenService whose address may not have resolved yet. */
const tokenService = (address: string | null) => ({
  tokenAddressOrNull: address ? { toString: () => address } : null,
})

function render(ctx: Record<string, unknown>) {
  assetContext.value = ctx
  return renderHook(() => useBalance()).result.current
}

describe("useBalance", () => {
  it("reports the balance at the active token address", () => {
    const stale = asset({ address: "0xstale", balance: 999 })
    const live = asset({ address: "0xlive", balance: 12 })

    const result = render({
      assets: [stale, live],
      liveAssetsLoaded: true,
      tokenService: tokenService("0xlive"),
    })

    expect(result.boldBalance).toBe("12.00")
    expect(result.balanceKnown).toBe(true)
  })

  it("holds the loading state when a cold cache is ambiguous", () => {
    // Two cached rows, no address yet: the selector declines to guess, and the
    // hook must not present that as a confident zero — the placeholder stays up.
    const result = render({
      assets: [
        asset({ address: "0xstale", balance: 999 }),
        asset({ address: "0xlive", balance: 12 }),
      ],
      liveAssetsLoaded: false,
      tokenService: tokenService(null),
    })

    expect(result.boldAsset).toBeNull()
    expect(result.balanceKnown).toBe(false)
    expect(result.assetsLoaded).toBe(false)
  })

  it("reports a real zero once a live fetch completes without finding the token", () => {
    // Empty accounts have their zero-balance assets filtered out, so "no asset"
    // after a successful fetch is the truth, not an unknown.
    const result = render({
      assets: [],
      liveAssetsLoaded: true,
      tokenService: tokenService("0xlive"),
    })

    expect(result.boldAsset).toBeNull()
    expect(result.boldBalance).toBe("0.00")
    expect(result.balanceKnown).toBe(true)
  })

  it("renders a lone cached row before the token address resolves", () => {
    const result = render({
      assets: [asset({ address: "0xlive", balance: 7 })],
      liveAssetsLoaded: false,
      tokenService: tokenService(null),
    })

    expect(result.boldBalance).toBe("7.00")
    expect(result.balanceKnown).toBe(true)
    // Still not a live figure — overspend gating must keep distrusting it.
    expect(result.assetsLoaded).toBe(false)
  })

  it("does not throw when the token service has no address yet", () => {
    expect(() =>
      render({ assets: null, liveAssetsLoaded: false, tokenService: tokenService(null) }),
    ).not.toThrow()
  })
})
