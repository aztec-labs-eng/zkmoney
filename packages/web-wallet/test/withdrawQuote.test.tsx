import React, { act } from "react"
import { createRoot, type Root } from "react-dom/client"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { Network } from "@obsidion/core/constants"
import {
  useWithdrawalQuote,
  WithdrawalEstimate,
  type RequestWithdrawalQuote,
} from "../src/features/withdraw/withdrawQuote"
import type { WithdrawalReceiveAsset } from "../src/features/withdraw/withdrawAssets"

function Harness({
  receiveAsset,
  amountDisplay,
  enabled = true,
  network = Network.MAINNET,
  requestQuote,
}: {
  receiveAsset: WithdrawalReceiveAsset
  amountDisplay: string
  enabled?: boolean
  network?: Network
  requestQuote: RequestWithdrawalQuote
}) {
  const state = useWithdrawalQuote({
    receiveAsset,
    amountDisplay,
    amountInDecimals: 18,
    enabled,
    network,
    requestQuote,
    debounceMs: 300,
  })
  return <WithdrawalEstimate receiveAsset={receiveAsset} state={state} />
}

function deferred<T>() {
  let resolve!: (value: T) => void
  let reject!: (reason: unknown) => void
  const promise = new Promise<T>((res, rej) => {
    resolve = res
    reject = rej
  })
  return { promise, resolve, reject }
}

describe("withdrawal quotes", () => {
  let container: HTMLDivElement
  let root: Root

  beforeEach(() => {
    vi.useFakeTimers()
    container = document.createElement("div")
    document.body.appendChild(container)
    root = createRoot(container)
  })

  afterEach(async () => {
    await act(async () => root.unmount())
    container.remove()
    vi.useRealTimers()
  })

  const render = (props: React.ComponentProps<typeof Harness>) =>
    act(async () => root.render(<Harness {...props} />))

  const state = () =>
    container.querySelector("[data-quote-state]")?.getAttribute("data-quote-state")

  it("exposes idle, loading, and exact stablecoin ready states", async () => {
    const pending = deferred<{ amountOut: bigint; decimals: 6 }>()
    const requestQuote = vi.fn(() => pending.promise)
    await render({ receiveAsset: "USDC", amountDisplay: "", enabled: false, requestQuote })
    expect(state()).toBe("idle")

    await render({ receiveAsset: "USDC", amountDisplay: "2", requestQuote })
    expect(state()).toBe("loading")
    expect(container.textContent).toContain("Loading…")

    await act(async () => void (await vi.advanceTimersByTimeAsync(300)))
    expect(requestQuote).toHaveBeenCalledWith("USDC", 2_000_000_000_000_000_000n)
    await act(async () => pending.resolve({ amountOut: 1_999_123n, decimals: 6 }))
    expect(state()).toBe("ready")
    expect(container.textContent).toContain("1.999123 USDC")
    expect(container.textContent).toContain("current pool state")
  })

  it("renders ETH output with eighteen decimals", async () => {
    const requestQuote = vi.fn(async () => ({
      amountOut: 123_456_789_012_345_678n,
      decimals: 18 as const,
    }))
    await render({ receiveAsset: "ETH", amountDisplay: "500", requestQuote })
    await act(async () => void (await vi.advanceTimersByTimeAsync(300)))

    expect(state()).toBe("ready")
    expect(container.textContent).toContain("0.123456789012345678 ETH")
  })

  it("quotes on sandbox too — only testnet has no quote source", async () => {
    const requestQuote = vi.fn(async () => ({
      amountOut: 1_980_000_000_000_000_000n,
      decimals: 18 as const,
    }))
    await render({
      receiveAsset: "USDC",
      amountDisplay: "2",
      network: Network.SANDBOX,
      requestQuote,
    })
    await act(async () => void (await vi.advanceTimersByTimeAsync(300)))

    expect(state()).toBe("ready")
    expect(container.textContent).toContain("1.98 USDC")
  })

  it("makes testnet and failed quotes unavailable without blocking", async () => {
    const requestQuote = vi.fn(async () => ({ amountOut: 1n, decimals: 6 as const }))
    await render({
      receiveAsset: "USDT",
      amountDisplay: "2",
      network: Network.TESTNET,
      requestQuote,
    })
    expect(state()).toBe("unavailable")
    expect(container.textContent).toContain("Estimate unavailable")
    expect(requestQuote).not.toHaveBeenCalled()

    const failed = vi.fn(async () => {
      throw new Error("RPC unavailable")
    })
    await render({ receiveAsset: "USDT", amountDisplay: "3", requestQuote: failed })
    await act(async () => void (await vi.advanceTimersByTimeAsync(300)))
    expect(state()).toBe("unavailable")
    expect(container.textContent).toContain("Estimate unavailable")
  })

  it("ignores a stale response after the amount and route change", async () => {
    const usdc = deferred<{ amountOut: bigint; decimals: 6 }>()
    const eth = deferred<{ amountOut: bigint; decimals: 18 }>()
    const requestQuote = vi.fn((output: "USDC" | "USDT" | "ETH") =>
      output === "USDC" ? usdc.promise : eth.promise,
    )

    await render({ receiveAsset: "USDC", amountDisplay: "2", requestQuote })
    await act(async () => void (await vi.advanceTimersByTimeAsync(300)))
    await render({ receiveAsset: "ETH", amountDisplay: "3", requestQuote })
    await act(async () => void (await vi.advanceTimersByTimeAsync(300)))

    await act(async () => usdc.resolve({ amountOut: 9_999_999n, decimals: 6 }))
    expect(state()).toBe("loading")
    expect(container.textContent).not.toContain("9.999999 USDC")

    await act(async () => eth.resolve({ amountOut: 1_000_000_000_000_000_000n, decimals: 18 }))
    expect(state()).toBe("ready")
    expect(container.textContent).toContain("1 ETH")
  })
})
