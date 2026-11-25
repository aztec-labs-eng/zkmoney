/**
 * The ether.fi verdict as the withdraw flow reads it: through the wallet's own L1 client on mainnet,
 * a public mainnet RPC elsewhere, and Optimism's, pinned to the address still in the field.
 */
import { act, createElement } from "react"
import { createRoot, type Root } from "react-dom/client"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { getAddress } from "viem"
import { Network } from "@obsidion/core/constants"

const h = vi.hoisted(() => ({
  readContract: vi.fn(),
  publicRead: vi.fn(),
  optimismRead: vi.fn(),
  network: "mainnet" as string,
  features: {},
}))

vi.mock("../../../src/config/oxideTuple", () => ({
  l1PublicClient: () => ({ readContract: h.readContract }),
}))
vi.mock("viem", async (importOriginal) => ({
  ...(await importOriginal<typeof import("viem")>()),
  createPublicClient: ({ chain }: { chain: { id: number } }) => ({
    readContract: chain.id === 10 ? h.optimismRead : h.publicRead,
  }),
}))

const { useEtherfiAddressVerdict } = await import(
  "@obsidion/wallet-features/flows/withdraw/useEtherfiAddressVerdict"
)
const { openTestSession } = await import("../../support/session")
const { closeSession } = await import("../../../src/session/session")

const TARGET = getAddress(`0x${"dd".repeat(20)}`)

describe("useEtherfiAddressVerdict", () => {
  let container: HTMLDivElement
  let root: Root
  let renders: string[]
  let session: ReturnType<typeof openTestSession>
  const kind = () => container.textContent
  const Probe = ({ address, waitMs }: { address: typeof TARGET | null; waitMs?: number }) => {
    const verdict = useEtherfiAddressVerdict(session, address, waitMs).kind
    renders.push(verdict)
    return createElement("span", null, verdict)
  }
  const render = (address: typeof TARGET | null, waitMs?: number) =>
    act(async () => root.render(createElement(Probe, { address, waitMs })))
  const pass = (ms: number) => act(async () => void (await vi.advanceTimersByTimeAsync(ms)))

  beforeEach(() => {
    vi.useFakeTimers()
    h.network = Network.MAINNET
    session = openTestSession({ config: h as never })
    h.readContract.mockReset()
    h.publicRead.mockReset()
    h.optimismRead.mockReset().mockResolvedValue(false)
    renders = []
    container = document.createElement("div")
    document.body.appendChild(container)
    root = createRoot(container)
  })

  afterEach(async () => {
    await act(async () => root.unmount())
    container.remove()
    vi.useRealTimers()
    closeSession()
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

  it("never shows a new address the last one's verdict", async () => {
    h.readContract.mockResolvedValue(false)
    await render(TARGET)
    await pass(300)
    expect(kind()).toBe("rejected")
    renders = []
    await render(getAddress(`0x${"ee".repeat(20)}`))
    expect(renders[0]).toBe("checking")
  })

  it("reads unknown when the factory does not answer", async () => {
    h.readContract.mockRejectedValue(new Error("rpc down"))
    await render(TARGET)
    await pass(300)
    expect(kind()).toBe("checking")
    // Past the retries' backoff.
    await pass(1_500)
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

  it("asks mainnet from a testnet build", async () => {
    h.network = Network.TESTNET
    h.publicRead.mockResolvedValue(false)
    await render(TARGET)
    await pass(300)
    expect(kind()).toBe("rejected")
    expect(h.readContract).not.toHaveBeenCalled()
  })

  it("confirms an Optimism safe whose mainnet top-up contract is not deployed", async () => {
    h.readContract.mockResolvedValue(false)
    h.optimismRead.mockResolvedValue(true)
    await render(TARGET)
    await pass(300)
    expect(kind()).toBe("account")
  })
})
