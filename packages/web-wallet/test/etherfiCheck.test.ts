/**
 * The ether.fi verdict: one read of the top-up factory's registry on mainnet, nothing on a network
 * without one, and a hook that keeps the verdict pinned to the address still in the field.
 */
import { act, createElement } from "react"
import { createRoot, type Root } from "react-dom/client"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { getAddress } from "viem"
import { Network } from "@obsidion/core/constants"

const h = vi.hoisted(() => ({
  readContract: vi.fn(),
  network: "mainnet" as string,
}))

vi.mock("../src/config/env", () => ({ getConfig: () => ({ network: h.network }) }))
vi.mock("../src/config/oxideTuple", () => ({
  l1PublicClient: () => ({ readContract: h.readContract }),
}))

const { checkEtherfiAddress, ETHERFI_TOPUP_FACTORY, useEtherfiAddressVerdict } = await import(
  "../src/features/withdraw/etherfiCheck"
)

const TARGET = getAddress(`0x${"dd".repeat(20)}`)
const FACTORY = ETHERFI_TOPUP_FACTORY[Network.MAINNET]!

describe("checkEtherfiAddress", () => {
  it("confirms an address the factory deployed, and asks the factory about that address", async () => {
    const readContract = vi.fn().mockResolvedValue(true)
    await expect(
      checkEtherfiAddress(TARGET, { client: { readContract }, factory: FACTORY }),
    ).resolves.toEqual({ kind: "confirmed" })
    expect(readContract).toHaveBeenCalledWith(
      expect.objectContaining({
        address: FACTORY,
        functionName: "isTopUpContract",
        args: [TARGET],
      }),
    )
  })

  it("rejects an address the factory did not deploy", async () => {
    const readContract = vi.fn().mockResolvedValue(false)
    await expect(
      checkEtherfiAddress(TARGET, { client: { readContract }, factory: FACTORY }),
    ).resolves.toEqual({ kind: "rejected" })
  })

  it("leaves the address unchecked where there is no factory, without a read", async () => {
    const readContract = vi.fn()
    await expect(
      checkEtherfiAddress(TARGET, { client: { readContract }, factory: undefined }),
    ).resolves.toEqual({ kind: "unchecked" })
    expect(readContract).not.toHaveBeenCalled()
  })

  it("names the factory on mainnet only", () => {
    expect(ETHERFI_TOPUP_FACTORY[Network.MAINNET]).toMatch(/^0x[0-9a-fA-F]{40}$/)
    expect(ETHERFI_TOPUP_FACTORY[Network.TESTNET]).toBeUndefined()
    expect(ETHERFI_TOPUP_FACTORY[Network.SANDBOX]).toBeUndefined()
  })
})

describe("useEtherfiAddressVerdict", () => {
  let container: HTMLDivElement
  let root: Root
  const kind = () => container.textContent
  const Probe = ({ address, waitMs }: { address: typeof TARGET | null; waitMs?: number }) =>
    createElement("span", null, useEtherfiAddressVerdict(address, waitMs).kind)
  const render = (address: typeof TARGET | null, waitMs?: number) =>
    act(async () => root.render(createElement(Probe, { address, waitMs })))
  const pass = (ms: number) => act(async () => void (await vi.advanceTimersByTimeAsync(ms)))

  beforeEach(() => {
    vi.useFakeTimers()
    h.network = Network.MAINNET
    h.readContract.mockReset()
    container = document.createElement("div")
    document.body.appendChild(container)
    root = createRoot(container)
  })

  afterEach(async () => {
    await act(async () => root.unmount())
    container.remove()
    vi.useRealTimers()
  })

  it("is idle with no address, checks through the debounce, then lands the read", async () => {
    h.readContract.mockResolvedValue(true)
    await render(null)
    expect(kind()).toBe("idle")
    await render(TARGET)
    expect(kind()).toBe("checking")
    expect(h.readContract).not.toHaveBeenCalled()
    await pass(300)
    expect(kind()).toBe("confirmed")
  })

  it("reads unknown when the factory does not answer", async () => {
    h.readContract.mockRejectedValue(new Error("rpc down"))
    await render(TARGET)
    await pass(300)
    expect(kind()).toBe("unknown")
  })

  it("reads unknown once the wait passes, then takes a late answer", async () => {
    let answer!: (value: boolean) => void
    h.readContract.mockReturnValue(new Promise<boolean>((resolve) => (answer = resolve)))
    await render(TARGET, 1_000)
    await pass(300)
    expect(kind()).toBe("checking")
    await pass(700)
    expect(kind()).toBe("unknown")
    await act(async () => answer(false))
    expect(kind()).toBe("rejected")
  })

  it("stays unchecked on a network without a factory", async () => {
    h.network = Network.TESTNET
    await render(TARGET)
    await pass(300)
    expect(kind()).toBe("unchecked")
    expect(h.readContract).not.toHaveBeenCalled()
  })
})
