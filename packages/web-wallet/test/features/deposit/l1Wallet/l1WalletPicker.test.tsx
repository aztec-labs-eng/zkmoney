/**
 * The deposit screen holds a funding click only while the wallet picker is up, so the adapter has
 * to say when it is: `pickerOpen` mirrors RainbowKit's connect-modal state, and `connect` raises
 * that modal while nothing is connected.
 */
import { act } from "react"
import { createRoot, type Root } from "react-dom/client"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"

const rk = vi.hoisted(() => ({
  // RainbowKit offers the connect modal only while disconnected, the account modal only connected.
  connected: false,
  connectModalOpen: false,
  openConnectModal: vi.fn(() => {
    rk.connectModalOpen = true
  }),
  openAccountModal: vi.fn(),
}))
vi.mock("@rainbow-me/rainbowkit", () => ({
  useConnectModal: () => ({
    connectModalOpen: rk.connectModalOpen,
    openConnectModal: rk.connected ? undefined : rk.openConnectModal,
  }),
  useAccountModal: () => ({
    accountModalOpen: false,
    openAccountModal: rk.connected ? rk.openAccountModal : undefined,
  }),
}))
vi.mock("wagmi", () => ({
  useAccount: () => ({ isConnecting: false, isReconnecting: false }),
  useSwitchChain: () => ({ switchChainAsync: vi.fn(), isPending: false }),
}))
vi.mock("../../../../src/errors/errorModal", () => ({ showReportableError: vi.fn() }))
vi.mock("wagmi/actions", () => ({
  getAccount: () => ({}),
  switchChain: vi.fn(),
  disconnect: vi.fn(),
}))
const config = vi.hoisted(() => ({ state: {}, setState: vi.fn() }))
vi.mock("../../../../src/features/deposit/wagmi", () => ({ wagmiConfig: () => config }))

const { useL1Wallet } = await import("../../../../src/features/deposit/l1Wallet")

let latest: ReturnType<typeof useL1Wallet> | undefined
function Probe() {
  latest = useL1Wallet({ expectedChainId: 1 })
  return null
}

let container: HTMLDivElement
let root: Root
const render = () => act(async () => root.render(<Probe />))

beforeEach(() => {
  vi.clearAllMocks()
  rk.connected = false
  rk.connectModalOpen = false
  latest = undefined
  container = document.createElement("div")
  document.body.appendChild(container)
  root = createRoot(container)
})

afterEach(async () => {
  await act(async () => root.unmount())
  container.remove()
})

describe("useL1Wallet — picker state", () => {
  it("reports the picker as open from connect() until RainbowKit closes it", async () => {
    await render()
    expect(latest!.account).toBeNull()
    expect(latest!.pickerOpen).toBe(false)

    await act(async () => latest!.connect())
    expect(rk.openConnectModal).toHaveBeenCalledOnce()
    await render()
    expect(latest!.pickerOpen).toBe(true)

    rk.connectModalOpen = false
    await render()
    expect(latest!.pickerOpen).toBe(false)
  })
})

describe("useL1Wallet — another wallet", () => {
  it("disconnects, then opens the connect modal once RainbowKit offers it", async () => {
    rk.connected = true
    await render()

    await act(async () => latest!.connectAnother())
    expect(config.setState).toHaveBeenCalledWith(
      expect.objectContaining({ status: "disconnected", current: null }),
    )
    expect(rk.openConnectModal).not.toHaveBeenCalled()
    expect(rk.openAccountModal).not.toHaveBeenCalled()
    expect(latest!.pickerOpen).toBe(true)

    rk.connected = false
    await render()
    expect(rk.openConnectModal).toHaveBeenCalledOnce()
    expect(latest!.pickerOpen).toBe(true)

    rk.connectModalOpen = false
    await render()
    expect(latest!.pickerOpen).toBe(false)
    expect(rk.openConnectModal).toHaveBeenCalledOnce()
  })

  it("opens the connect modal at once with nothing connected", async () => {
    await render()
    await act(async () => latest!.connectAnother())
    expect(rk.openConnectModal).toHaveBeenCalledOnce()
    await render()
    expect(latest!.pickerOpen).toBe(true)
  })
})
