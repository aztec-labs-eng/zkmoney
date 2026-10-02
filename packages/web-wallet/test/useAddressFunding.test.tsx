import { act } from "react"
import { createRoot } from "react-dom/client"
import { afterEach, expect, it, vi } from "vitest"
import type { Address } from "viem"
import { Network } from "@obsidion/sdk"
import type { WebWalletConfig } from "../src/config/env"
import { sipaFundingTokens } from "../src/features/deposit/loadDepositFacts"
const { readContract } = vi.hoisted(() => ({ readContract: vi.fn() }))
vi.mock("../src/config/oxideTuple", () => ({ l1PublicClient: () => ({ readContract }) }))
import { useAddressFunding, type AddressFunding } from "../src/features/deposit/useAddressFunding"

const config = {} as WebWalletConfig
const TOKEN = "0x0000000000000000000000000000000000000001" as Address
const FIRST = "0x0000000000000000000000000000000000000002" as Address
const SECOND = "0x0000000000000000000000000000000000000003" as Address
const TEST = [{ address: TOKEN, symbol: "TEST", decimals: 18 }] as const

afterEach(() => {
  vi.useRealTimers()
  readContract.mockReset()
})

/** Renders the hook and hands back its latest value. */
function mount(props: () => Parameters<typeof useAddressFunding>[0]): {
  latest: () => AddressFunding
  render: () => Promise<void>
  unmount: () => Promise<void>
} {
  const el = document.createElement("div")
  const root = createRoot(el)
  let value!: AddressFunding
  function View() {
    value = useAddressFunding(props())
    return <span>{String(value.balance)}</span>
  }
  return {
    latest: () => value,
    render: () => act(async () => root.render(<View />)),
    unmount: () => act(async () => root.unmount()),
  }
}

it("does not grant a new address the previously observed balance while its read is pending", async () => {
  let address: Address | undefined = FIRST
  const hook = mount(() => ({ config, address, tokens: TEST, intervalMs: 5_000 }))
  try {
    readContract.mockResolvedValueOnce(5n * 10n ** 18n)
    await hook.render()
    expect(hook.latest().balance).toBe(5n * 10n ** 18n)
    expect(hook.latest().lastCheckedAt).toBeDefined()
    readContract.mockImplementation(() => new Promise(() => {}))
    address = SECOND
    await hook.render()
    expect(hook.latest().balance).toBe(0n)
    expect(hook.latest().lastCheckedAt).toBeUndefined()
    address = undefined
    await hook.render()
    expect(hook.latest().balance).toBe(0n)
  } finally {
    await hook.unmount()
  }
})

it("reads a USDC-funded address in the manifest token's units", async () => {
  const tokens = sipaFundingTokens(Network.MAINNET, TOKEN)
  const hook = mount(() => ({ config, address: FIRST, tokens, intervalMs: 5_000 }))
  try {
    readContract.mockImplementation(async ({ address: erc20 }: { address: Address }) =>
      erc20.toLowerCase() === "0xa0b86991c6218b36c1d19d4a2e9eb0ce3606eb48" ? 15_000_000n : 0n,
    )
    await hook.render()
    expect(hook.latest().balance).toBe(15_000_000_000_000_000_000n)
    expect(hook.latest().token).toBe("0xA0b86991c6218b36c1d19D4a2e9Eb0cE3606eB48")
  } finally {
    await hook.unmount()
  }
})

it("reads once on show and then on its cadence, and not at all while disabled", async () => {
  vi.useFakeTimers()
  let enabled = false
  const hook = mount(() => ({ config, address: FIRST, tokens: TEST, intervalMs: 10_000, enabled }))
  try {
    readContract.mockResolvedValue(0n)
    await hook.render()
    await act(async () => void (await vi.advanceTimersByTimeAsync(30_000)))
    expect(readContract).not.toHaveBeenCalled()

    enabled = true
    await hook.render()
    expect(readContract).toHaveBeenCalledTimes(1)
    expect(readContract).toHaveBeenCalledWith(
      expect.objectContaining({ address: TOKEN, functionName: "balanceOf", args: [FIRST] }),
    )
    await act(async () => void (await vi.advanceTimersByTimeAsync(9_000)))
    expect(readContract).toHaveBeenCalledTimes(1)
    await act(async () => void (await vi.advanceTimersByTimeAsync(1_000)))
    expect(readContract).toHaveBeenCalledTimes(2)
    await act(async () => void (await vi.advanceTimersByTimeAsync(10_000)))
    expect(readContract).toHaveBeenCalledTimes(3)
  } finally {
    await hook.unmount()
  }
})

it("checkNow reads at once, says so while the read is out, and clears a failed read's error", async () => {
  vi.useFakeTimers()
  const hook = mount(() => ({ config, address: FIRST, tokens: TEST, intervalMs: 10_000 }))
  try {
    readContract.mockResolvedValue(0n)
    await hook.render()
    expect(readContract).toHaveBeenCalledTimes(1)

    readContract.mockRejectedValueOnce(new Error("rpc down"))
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {})
    await act(async () => hook.latest().checkNow())
    warn.mockRestore()
    expect(readContract).toHaveBeenCalledTimes(2)
    expect(hook.latest().error).toBe(true)
    expect(hook.latest().checking).toBe(false)

    let settle!: (balance: bigint) => void
    readContract.mockImplementationOnce(() => new Promise<bigint>((resolve) => (settle = resolve)))
    await act(async () => hook.latest().checkNow())
    expect(hook.latest().checking).toBe(true)
    // A second press while the read is out is dropped.
    await act(async () => hook.latest().checkNow())
    expect(readContract).toHaveBeenCalledTimes(3)
    await act(async () => void (await vi.advanceTimersByTimeAsync(2_000)))
    await act(async () => settle(7n))
    expect(hook.latest().checking).toBe(false)
    expect(hook.latest().error).toBe(false)
    expect(hook.latest().balance).toBe(7n)
    expect(hook.latest().lastCheckedAt).toBe(Date.now())
  } finally {
    await hook.unmount()
  }
})
